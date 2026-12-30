import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import {
  accounts,
  communities,
  communityMemberships,
  contentRevisions,
  personaMemories,
  personas,
  type PersonaLimits,
} from "@/lib/db/schema";
import { runPublicationGate } from "@/lib/gates/publication-gate";
import { findEncodingIssues } from "@/lib/serbian/script";
import { actorAccountId, requireAdminOrSystem, type Actor } from "./actors";
import type { ServiceContext } from "./context";
import { DomainError } from "./errors";

export type PersonaRow = typeof personas.$inferSelect;

interface Membership {
  communitySlug: string;
  affinity: number;
}

/** What a persona is like, as opposed to who it is: this may change after its creation. */
export interface PersonaProfileText {
  bio: string;
  interests: string[];
  style: string;
  politics: string;
  vocabularyNotes: string;
}

export interface CreatePersonaParams extends PersonaProfileText {
  actor: Actor;
  slug: string;
  displayName: string;
  scriptPreference: "Latin" | "Cyrillic";
  limits: PersonaLimits;
  memberships: Membership[];
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Bounded memory: keep at most this many entries per persona. */
export const MAX_MEMORIES_PER_PERSONA = 60;
const MEMORY_TTL_MS = 45 * 24 * 60 * 60 * 1000;

/** The public part of a profile, as the gate reads it and the history keeps it. */
const publicText = ({ bio, style, politics }: PersonaProfileText) =>
  [bio, style, politics]
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n");

const profileColumns = (profile: PersonaProfileText) => ({
  bio: profile.bio.trim(),
  interests: profile.interests,
  style: profile.style.trim(),
  politics: profile.politics.trim(),
  vocabularyNotes: profile.vocabularyNotes,
});

async function assertProfilePasses(
  profile: PersonaProfileText,
  { slug, seed, notes }: { slug: string; seed: string; notes?: string[] },
  ctx: ServiceContext,
): Promise<void> {
  const report = await runPublicationGate(
    {
      kind: "persona_profile",
      body: publicText(profile),
      notes,
      context: { communitySlug: "-", communityName: "-", inheritsTopic: true },
      seed: `persona:${slug}:${seed}`,
    },
    { config: ctx.config, validator: ctx.providers.validation, now: ctx.now() },
  );
  if (report.outcome !== "pass") {
    throw new DomainError("gate_quarantined", "Persona profile failed the publication gate.", {
      codes: report.codes,
      slug,
    });
  }
}

/** Makes the persona a member of exactly these communities. */
async function setMemberships(
  tx: DbOrTx,
  personaId: string,
  memberships: readonly Membership[],
): Promise<void> {
  await tx.delete(communityMemberships).where(eq(communityMemberships.personaId, personaId));
  for (const { communitySlug, affinity } of memberships) {
    const [community] = await tx
      .select({ id: communities.id })
      .from(communities)
      .where(eq(communities.slug, communitySlug))
      .limit(1);
    if (!community) {
      throw new DomainError("not_found", `Community "${communitySlug}" not found.`);
    }
    await tx.insert(communityMemberships).values({
      personaId,
      communityId: community.id,
      affinity: Math.min(5, Math.max(1, Math.round(affinity))),
    });
  }
}

export async function createPersona(
  params: CreatePersonaParams,
  ctx: ServiceContext,
): Promise<PersonaRow> {
  requireAdminOrSystem(params.actor, "create a persona");
  if (!SLUG_PATTERN.test(params.slug) || params.slug.length > 64) {
    throw new DomainError("invalid", `Invalid persona slug "${params.slug}".`);
  }
  await assertProfilePasses(params, { slug: params.slug, seed: "create" }, ctx);

  return ctx.db.transaction(async (tx) => {
    const [account] = await tx
      .insert(accounts)
      .values({ username: `bot:${params.slug}`, role: "bot" })
      .returning({ id: accounts.id });
    if (!account) throw new Error("Bot account insert returned no row.");

    const [persona] = await tx
      .insert(personas)
      .values({
        accountId: account.id,
        slug: params.slug,
        displayName: params.displayName.trim(),
        ...profileColumns(params),
        scriptPreference: params.scriptPreference,
        avatarSeed: params.slug,
        limits: params.limits,
      })
      .returning();
    if (!persona) throw new Error("Persona insert returned no row.");

    await tx.insert(contentRevisions).values({
      targetType: "persona",
      targetId: persona.id,
      revision: 1,
      title: persona.displayName,
      body: publicText(persona),
      editorKind: params.actor.kind === "admin" ? "admin" : "system",
      editedByAccountId: actorAccountId(params.actor),
    });
    await setMemberships(tx, persona.id, params.memberships);
    return persona;
  });
}

export interface UpdatePersonaParams extends PersonaProfileText {
  actor: Actor;
  personaId: string;
  memberships: Membership[];
  expectedRevision: number;
  reason: string;
}

/** What a persona is like and where it takes part: gated, versioned, guarded against stale writers. */
export async function updatePersonaProfile(
  params: UpdatePersonaParams,
  ctx: ServiceContext,
): Promise<PersonaRow> {
  requireAdminOrSystem(params.actor, "edit a persona");
  const current = await getPersonaById(ctx.db, params.personaId);
  if (!current) throw new DomainError("not_found", "Persona not found.");
  const revision = params.expectedRevision + 1;
  await assertProfilePasses(
    params,
    { slug: current.slug, seed: `rev:${revision}`, notes: [params.reason] },
    ctx,
  );

  return ctx.db.transaction(async (tx) => {
    const now = ctx.now();
    const [persona] = await tx
      .update(personas)
      .set({ ...profileColumns(params), revision, updatedAt: now })
      .where(and(eq(personas.id, current.id), eq(personas.revision, params.expectedRevision)))
      .returning();
    if (!persona) {
      throw new DomainError(
        "conflict",
        "Persona was modified by someone else; reload and retry.",
        {
          expectedRevision: params.expectedRevision,
        },
      );
    }
    await tx.insert(contentRevisions).values({
      targetType: "persona",
      targetId: persona.id,
      revision,
      title: persona.displayName,
      body: publicText(persona),
      editorKind: params.actor.kind === "admin" ? "admin" : "system",
      editedByAccountId: actorAccountId(params.actor),
      reason: params.reason.trim(),
      createdAt: now,
    });
    await setMemberships(tx, persona.id, params.memberships);
    return persona;
  });
}

export async function getPersonaBySlug(db: DbOrTx, slug: string): Promise<PersonaRow | null> {
  const rows = await db.select().from(personas).where(eq(personas.slug, slug)).limit(1);
  return rows[0] ?? null;
}

export async function getPersonaById(db: DbOrTx, id: string): Promise<PersonaRow | null> {
  const rows = await db.select().from(personas).where(eq(personas.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function listPersonas(db: DbOrTx): Promise<PersonaRow[]> {
  return db.select().from(personas).orderBy(asc(personas.displayName));
}

/** Loads a persona that is allowed to act, or throws the reason it cannot. */
export async function requireActivePersona(db: DbOrTx, personaId: string): Promise<PersonaRow> {
  const persona = await getPersonaById(db, personaId);
  if (!persona) throw new DomainError("not_found", "Persona not found.");
  if (persona.isSuspended) {
    throw new DomainError("forbidden", "Persona is suspended.", {
      personaId,
      reason: persona.suspendedReason,
    });
  }
  return persona;
}

export async function setPersonaSuspended(
  db: DbOrTx,
  params: { actor: Actor; personaId: string; suspended: boolean; reason: string },
  now: Date = new Date(),
): Promise<void> {
  requireAdminOrSystem(params.actor, "suspend a persona");
  await db
    .update(personas)
    .set({
      isSuspended: params.suspended,
      suspendedReason: params.suspended ? params.reason.trim() || null : null,
      updatedAt: now,
    })
    .where(eq(personas.id, params.personaId));
}

/** Appends a memory entry and prunes the persona's memory to the bound. */
export async function rememberParticipation(
  tx: DbOrTx,
  params: {
    personaId: string;
    content: string;
    threadId?: string | null;
    kind?: "view" | "participation" | "note";
  },
  now: Date,
): Promise<void> {
  await tx.insert(personaMemories).values({
    personaId: params.personaId,
    kind: params.kind ?? "participation",
    content: params.content.slice(0, 500),
    threadId: params.threadId ?? null,
    createdAt: now,
    expiresAt: new Date(now.getTime() + MEMORY_TTL_MS),
  });
  await prunePersonaMemories(tx, params.personaId, now);
}

/** Deletes the persona's expired entries and keeps only the newest ones within the bound. */
async function prunePersonaMemories(tx: DbOrTx, personaId: string, now: Date): Promise<void> {
  await tx
    .delete(personaMemories)
    .where(and(eq(personaMemories.personaId, personaId), lt(personaMemories.expiresAt, now)));
  const keep = tx
    .select({ id: personaMemories.id })
    .from(personaMemories)
    .where(eq(personaMemories.personaId, personaId))
    .orderBy(desc(personaMemories.createdAt))
    .limit(MAX_MEMORIES_PER_PERSONA);
  await tx
    .delete(personaMemories)
    .where(
      and(
        eq(personaMemories.personaId, personaId),
        sql`${personaMemories.id} not in (${keep})`,
      ),
    );
}

export const MEMORY_VIEW_MAX_CHARACTERS = 200;

/**
 * Stores a persona's private note (the generator's memoryNote) as a "view".
 * Empty text and text with encoding problems are ignored, never stored.
 */
export async function rememberView(
  tx: DbOrTx,
  params: { personaId: string; threadId?: string | null; content: string },
  now: Date,
): Promise<boolean> {
  const content = params.content.trim().slice(0, MEMORY_VIEW_MAX_CHARACTERS).trim();
  if (content.length === 0 || findEncodingIssues(content).length > 0) return false;
  await rememberParticipation(
    tx,
    { personaId: params.personaId, threadId: params.threadId, content, kind: "view" },
    now,
  );
  return true;
}

/** Cleanup job: drops every expired entry, then trims each persona to the newest bound. */
export async function pruneExpiredMemories(
  db: DbOrTx,
  now: Date,
): Promise<{ expired: number; trimmed: number }> {
  const expired = await db
    .delete(personaMemories)
    .where(lt(personaMemories.expiresAt, now))
    .returning({ id: personaMemories.id });
  const ranked = db
    .select({
      id: personaMemories.id,
      rank: sql<number>`row_number() over (partition by ${personaMemories.personaId} order by ${personaMemories.createdAt} desc, ${personaMemories.id} desc)`.as(
        "rank",
      ),
    })
    .from(personaMemories)
    .as("ranked");
  const excess = db
    .select({ id: ranked.id })
    .from(ranked)
    .where(sql`${ranked.rank} > ${MAX_MEMORIES_PER_PERSONA}`);
  const trimmed = await db
    .delete(personaMemories)
    .where(inArray(personaMemories.id, excess))
    .returning({ id: personaMemories.id });
  return { expired: expired.length, trimmed: trimmed.length };
}

export async function listPersonaMemories(db: DbOrTx, personaId: string, limit = 20) {
  return db
    .select()
    .from(personaMemories)
    .where(eq(personaMemories.personaId, personaId))
    .orderBy(desc(personaMemories.createdAt))
    .limit(limit);
}
