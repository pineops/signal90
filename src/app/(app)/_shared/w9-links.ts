/** The file address for the in-page viewer: the person's W-9 by id, shown inline (own: through /me). */
export const w9ViewSrc = (userId: string, w9Id: string, own: boolean) => (own ? `/api/v1/me/w9?w9=${w9Id}&inline=1` : `/api/v1/users/${userId}/w9?w9=${w9Id}&inline=1`);

/** The full-page viewer, for Open in new tab. */
export const w9PageHref = (w9Id: string) => `/w9/${w9Id}`;
