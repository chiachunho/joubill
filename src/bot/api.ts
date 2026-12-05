import { Api } from "grammy";

import { serverEnv } from "@/lib/env";

/**
 * Send every bot message silently (no notification ping): stamps `disable_notification`
 * on each send* call that doesn't set it. Installed on both the bot's own api and
 * `getBotApi()`, so every message the app posts is silent whichever one sends it.
 */
export function silenceSends(api: Api): void {
  api.config.use((prev, method, payload, signal) => {
    if (method.startsWith("send") && payload && !("disable_notification" in payload)) {
      (payload as Record<string, unknown>).disable_notification = true;
    }
    return prev(method, payload, signal);
  });
}

let _api: Api | undefined;

/**
 * The bot's Telegram API without its update handlers. A leaf module on purpose: the
 * records layer posts group messages through it, and importing `getBot()` there would
 * pull in every command, which in turn imports the records layer (a cycle).
 */
export function getBotApi(): Api {
  if (_api) return _api;
  const api = new Api(serverEnv().TELEGRAM_BOT_TOKEN);
  silenceSends(api);
  _api = api;
  return api;
}
