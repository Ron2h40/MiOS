/** What MiOS asks Google for. Shared by the browser and the server. */
export const GOOGLE_SCOPES = [
  // Read events on the person's calendars.
  "https://www.googleapis.com/auth/calendar.events.readonly",
  // See the list of their calendars (names only), so they can pick which to read.
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  // Create the separate MiOS calendar and manage events on it, and nothing else.
  "https://www.googleapis.com/auth/calendar.app.created",
].join(" ");

/** Whether Google granted everything MiOS asks for (people can untick boxes). */
export const hasAllGoogleScopes = (granted: string | undefined): boolean => {
  const have = new Set((granted ?? "").split(" "));
  return GOOGLE_SCOPES.split(" ").every((s) => have.has(s));
};
