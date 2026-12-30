import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { COMMUNITY_FIXTURES } from "@/fixtures/communities";
import { PERSONA_FIXTURES } from "@/fixtures/personas";
import {
  comments,
  communities,
  communityMemberships,
  contentRevisions,
  personas,
  threads,
} from "@/lib/db/schema";
import { getCommunityBySlug } from "@/lib/domain/communities";
import { getPersonaBySlug } from "@/lib/domain/personas";
import { getPersonaProfile } from "@/lib/queries/personas";
import { seedDemo } from "@/lib/seed/demo";
import { testDb } from "./helpers";

const db = testDb();
const seed = () =>
  seedDemo(db, { now: new Date("2026-09-20T10:00:00Z"), createAdmin: false, log: () => {} });

describe("seeding a database that already has the forum", () => {
  it("brings communities and personas in line with the code, and touches nothing else", async () => {
    const first = await seed();
    expect(first.updated).toEqual({ communities: 0, personas: 0 });
    const texts = async () => [
      await db.select().from(threads).orderBy(threads.id),
      await db.select().from(comments).orderBy(comments.id),
    ];
    const before = await texts();

    // Somewhat as it was before the personas had convictions: one has none, another stays away.
    const politika = (await getCommunityBySlug(db, "politika"))!;
    await db
      .update(communities)
      .set({ rules: "Bez agitacije." })
      .where(eq(communities.id, politika.id));
    await db.update(personas).set({ politics: "" }).where(eq(personas.slug, "novosadjanka"));
    const goran = (await getPersonaBySlug(db, "goran-bec"))!;
    await db
      .delete(communityMemberships)
      .where(
        and(
          eq(communityMemberships.personaId, goran.id),
          eq(communityMemberships.communityId, politika.id),
        ),
      );

    const second = await seed();
    expect(second.updated).toEqual({ communities: 1, personas: 2 });
    expect(Object.values(second.created).every((count) => count === 0)).toBe(true);
    expect(await texts()).toEqual(before);
    expect(await getCommunityBySlug(db, "politika")).toMatchObject({
      revision: 2,
      rules: COMMUNITY_FIXTURES.find(({ slug }) => slug === "politika")!.rules,
    });
    for (const slug of ["goran-bec", "novosadjanka"]) {
      const { politics, memberships } = PERSONA_FIXTURES.find((one) => one.slug === slug)!;
      const profile = await getPersonaProfile(db, slug);
      expect(profile?.politics).toBe(politics);
      expect(profile?.communities.map((community) => community.slug).sort()).toEqual(
        memberships.map(({ communitySlug }) => communitySlug).sort(),
      );
    }
    const history = await db
      .select({ revision: contentRevisions.revision, reason: contentRevisions.reason })
      .from(contentRevisions)
      .where(eq(contentRevisions.targetId, goran.id))
      .orderBy(contentRevisions.revision);
    expect(history).toEqual([
      { revision: 1, reason: "" },
      { revision: 2, reason: "Usklađeno sa novom verzijom foruma." },
    ]);

    expect((await seed()).updated).toEqual({ communities: 0, personas: 0 });
  });
});
