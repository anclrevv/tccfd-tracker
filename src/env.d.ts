// Secret bindings cannot be declared in wrangler.jsonc without exposing values.
// Merge only their names into Wrangler's generated Env type.
interface Env {
  readonly TELEGRAM_BOT_TOKEN?: string;
  readonly TELEGRAM_CHANNEL_ID?: string;
}

declare namespace Cloudflare {
  interface Env {
    readonly TELEGRAM_BOT_TOKEN?: string;
    readonly TELEGRAM_CHANNEL_ID?: string;
  }
}
