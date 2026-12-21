# Supabase admin setup

The site remains hosted on GitHub Pages. Supabase provides login, roles, private AI keys, and the server-side chat proxy. Public sign-up stays disabled; admins create accounts and send their login link.
The Supabase JavaScript client is bundled locally at version 2.120.1; its MIT license is in `vendor/LICENSE-supabase-js`.

## 1. Create and configure a Supabase project

1. Create a project at [supabase.com/dashboard](https://supabase.com/dashboard).
2. In **Project Settings → API**, copy the Project URL and the `anon`/publishable key. These two values are public client configuration; never put the `service_role` key in the website.
3. In **Authentication → URL Configuration**, set the Site URL to `https://nandasbo202546-bit.github.io/My-Ai-chat-/` and allow that exact URL as a redirect URL.
4. In **Authentication → Providers → Email**, enable email OTP/magic links. Disable public sign-ups in **Authentication → Settings**.
5. Configure a custom SMTP provider in **Project Settings → Authentication → SMTP Settings** if you will send login links to people outside the Supabase project's team. Supabase's default email service is restricted.
6. In **SQL Editor**, run `supabase/schema.sql`.
7. In **Authentication → Users**, invite/create the owner's email once. Then run the following SQL, replacing the address with the owner's email:

   ```sql
   update public.profiles
   set role = 'admin'
   where email = lower('owner@example.com');
   ```

   This is the one-time bootstrap. The browser never decides who is an admin.

## 2. Configure and deploy the Edge Functions

Install the Supabase CLI, log in, link the project, and set these function secrets:

```sh
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase secrets set SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
supabase secrets set SUPABASE_ANON_KEY=YOUR_ANON_KEY
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=YOUR_SERVICE_ROLE_KEY
supabase secrets set SUPABASE_SITE_URL=https://nandasbo202546-bit.github.io/My-Ai-chat-/
supabase functions deploy admin-users
supabase functions deploy chat
```

`SUPABASE_SERVICE_ROLE_KEY` must only be stored as an Edge Function secret. It must never be copied into `index.html`, `supabase-config.js`, or any other public file.

## 3. Set public website configuration

Edit `supabase-config.js` and set the Project URL and `anon`/publishable key:

```js
window.SUPABASE_CONFIG = {
  url: "https://YOUR_PROJECT_REF.supabase.co",
  anonKey: "YOUR_PUBLIC_ANON_OR_PUBLISHABLE_KEY"
};
```

Commit and push this public configuration. It is safe to expose the anon/publishable key because table access is protected by RLS; it is not the service-role key.

## 4. Use the site

1. Sign in with the owner's email and open the email login link.
2. Open **Admin ဆက်တင်** to set the bot name, provider, API key, and system prompt.
3. Use **အသုံးပြုသူ ဖိတ်ခေါ်မည်** to create user accounts. The user gets a magic login link by email.
4. Change an account role, disable/enable it, or remove it from the user list.

Chat history is stored locally in the signed-in user's browser profile. It is not shared with admins or other accounts. User management and AI settings require a working Supabase project configured in step 3. The included browser configuration is intentionally blank until the project owner adds their own public project URL/key.
