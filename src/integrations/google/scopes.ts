/** What MiOS asks Google for. Shared by the browser and the server. */
export const GOOGLE_SCOPES = [
  // Read the user's own calendar.
  "https://www.googleapis.com/auth/calendar.events.readonly",
  // Create the separate MiOS calendar and manage events on it, and nothing else.
  "https://www.googleapis.com/auth/calendar.app.created",
].join(" ");
