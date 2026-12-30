import { Bot } from "grammy";

import { ArchivedRecordError } from "@/lib/auth/errors";
import { TOAST } from "@/lib/buttons";
import { serverEnv } from "@/lib/env";

import { silenceSends } from "./api";
import { addCommand } from "./commands/add";
import { appCommand } from "./commands/app";
import { balanceCommand } from "./commands/balance";
import { deleteExpenseCallback } from "./commands/deleteExpense";
import { deleteGroupCallback } from "./commands/deleteGroupCallback";
import { expensePanel } from "./commands/expensePanel";
import { exportCommand } from "./commands/export";
import { helpCommand } from "./commands/help";
import { joinCommand } from "./commands/join";
import { linkCommand } from "./commands/link";
import { listCommand } from "./commands/list";
import { privatePick } from "./commands/privatePick";
import { receiptUploadHandler } from "./commands/receiptUpload";
import { restoreRecordCallback } from "./commands/restoreRecord";
import { settleCommand } from "./commands/settle";
import { startCommand } from "./commands/start";
import { timezoneCommand } from "./commands/timezone";
import { topicCommand } from "./commands/topic";
import { unlinkCommand } from "./commands/unlink";
import type { BotContext } from "./context";
import { chatMigration } from "./handlers/chatMigration";
import { forwardJoin } from "./handlers/forwardJoin";
import { registerUser } from "./middleware/registerUser";
import { trackMembership } from "./middleware/trackMembership";

let _bot: Bot<BotContext> | undefined;

/**
 * Lazy singleton — avoid requiring env at build / static-analysis time.
 * Instantiated on the first webhook hit, reused after.
 */
export function getBot(): Bot<BotContext> {
  if (_bot) return _bot;

  const bot = new Bot<BotContext>(serverEnv().TELEGRAM_BOT_TOKEN);

  silenceSends(bot.api);

  // Must precede registerUser: it upserts a groups row for the incoming chat id,
  // which would create an empty duplicate under the post-upgrade supergroup id.
  bot.use(chatMigration);
  bot.use(registerUser);
  bot.use(trackMembership);
  bot.use(forwardJoin);
  bot.use(deleteExpenseCallback);
  bot.use(restoreRecordCallback);
  bot.use(deleteGroupCallback);
  bot.use(expensePanel);
  bot.use(receiptUploadHandler);
  bot.use(startCommand);
  bot.use(helpCommand);
  bot.use(joinCommand);
  bot.use(linkCommand);
  bot.use(unlinkCommand);
  bot.use(timezoneCommand);
  bot.use(topicCommand);
  bot.use(addCommand);
  bot.use(appCommand);
  bot.use(listCommand);
  bot.use(balanceCommand);
  bot.use(settleCommand);
  bot.use(exportCommand);
  bot.use(privatePick);

  bot.catch(async (err) => {
    // 封存 (issue #210): a write that reached an archived record (a ForceReply answered after
    // the archive, a receipt photo) is refused after its row lock. Say so instead of failing
    // silently; the panel and ⊗ 刪除 check first and never get here.
    if (err.error instanceof ArchivedRecordError) {
      const ctx = err.ctx;
      await (
        ctx.callbackQuery
          ? ctx.answerCallbackQuery({ text: TOAST.archived, show_alert: true })
          : ctx.reply(TOAST.archived)
      ).catch(() => undefined);
      return;
    }
    console.error("[bot] unhandled error:", err);
  });

  _bot = bot;
  return bot;
}
