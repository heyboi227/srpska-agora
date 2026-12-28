const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Asking PostgreSQL for a row by anything else is an error, not an empty answer. */
export const isUuid = (value: string): boolean => UUID.test(value);
