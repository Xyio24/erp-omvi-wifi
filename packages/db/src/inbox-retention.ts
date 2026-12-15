import { sql } from "drizzle-orm";
import type { DbOrTx } from "./index";
import { inboxConversations, inboxMessages } from "./schema/inbox";
import { messageOutbox } from "./schema/messaging";

/**
 * Retensi kotak masuk WhatsApp: hapus pesan yang diterima sebelum `cutoff`, lalu percakapan yang
 * sudah tidak punya pesan dan tidak aktif sejak batas itu. Dipakai job harian worker dan tes API.
 * Balasan keluar (message_outbox dengan refType "inbox" / "inbox_auto", berisi rincian tagihan dan teks bebas staf)
 * ikut dihapus pada batas yang sama. Idempoten: dijalankan ulang tidak menghapus apa pun lagi.
 */
export async function purgeInboxBefore(tx: DbOrTx, cutoff: Date): Promise<{ messages: number; conversations: number; replies: number }> {
  const del = await tx.delete(inboxMessages).where(sql`${inboxMessages.receivedAt} < ${cutoff}`).returning({ id: inboxMessages.id });
  const convs = await tx
    .delete(inboxConversations)
    .where(
      sql`${inboxConversations.lastMessageAt} < ${cutoff} and not exists (select 1 from inbox_messages m where m.conversation_id = ${inboxConversations.id})`,
    )
    .returning({ id: inboxConversations.id });
  const replies = await tx
    .delete(messageOutbox)
    .where(sql`${messageOutbox.refType} in ('inbox', 'inbox_auto') and ${messageOutbox.createdAt} < ${cutoff}`)
    .returning({ id: messageOutbox.id });
  return { messages: del.length, conversations: convs.length, replies: replies.length };
}
