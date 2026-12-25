// SKYOWN Supabase connection settings.
//
// Fill in the two values from Supabase: Project Settings > API.
//   url:     the Project URL, looks like https://xxxxxxxx.supabase.co
//   anonKey: the "anon" / "public" key (a long key starting with eyJ, or one starting with sb_publishable_)
//
// Only the anon key goes here. NEVER put the service_role key (or any key starting with sb_secret_)
// in this file: it bypasses every security rule. The app refuses to run if it sees one.
//
// Leave BOTH values empty to run in local test mode: orders stay in this browser only and a warning
// banner is shown. Fill in only one of the two and the app stops with a setup message (on purpose,
// so a half-finished setup never silently falls back).
window.SKYOWN_SUPABASE = {
  url: 'https://nrinmofegxfhlfolsvrx.supabase.co',
  anonKey: 'sb_publishable_ZUuOrnKSOzP-jQvvxTs6Lw_ndImHBzP'
};
