// Secret bindings cannot be declared in wrangler.jsonc without exposing values.
// Merge only their names into Wrangler's generated Env type.
interface Env {
  readonly TELEGRAM_BOT_TOKEN?: string;
  readonly TELEGRAM_CHANNEL_ID?: string;
  readonly ARCHIVE_LOGIN_PASSWORD_HASH?: string;
  readonly ARCHIVE_LOGIN_PEPPER_KEY?: string;
  readonly ARCHIVE_LOGIN_RATE_KEY?: string;
}

declare namespace Cloudflare {
  interface Env {
    readonly TELEGRAM_BOT_TOKEN?: string;
    readonly TELEGRAM_CHANNEL_ID?: string;
    readonly ARCHIVE_LOGIN_PASSWORD_HASH?: string;
    readonly ARCHIVE_LOGIN_PEPPER_KEY?: string;
    readonly ARCHIVE_LOGIN_RATE_KEY?: string;
  }
}
