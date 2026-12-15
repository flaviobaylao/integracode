// MENSAGENS IMUTAVEIS (regra do Flavio, 15/dez/2026): toda mensagem que passou pelo chat fica
// guardada para sempre — nao some se o cliente ou o celular apagar no WhatsApp, e ninguem
// apaga pelo Integra. A trava e no proprio banco: DELETE/TRUNCATE em chat_messages da erro.
// Unica excecao: limpeza de ensaio do marketing (mensagens de teste), que liga
// integra.apagar_ensaio na mesma transacao.
import { sql } from "drizzle-orm";
import { db } from "./db";

export async function garantirMensagensImutaveis(): Promise<void> {
  try {
    await db.execute(sql.raw(`
      CREATE OR REPLACE FUNCTION integra_chat_messages_nao_apaga() RETURNS trigger AS $$
      BEGIN
        IF coalesce(current_setting('integra.apagar_ensaio', true), '') = '1' THEN
          RETURN OLD;
        END IF;
        RAISE EXCEPTION 'Mensagens do chat não podem ser apagadas (regra Integra 15/12/2026)';
      END;
      $$ LANGUAGE plpgsql;`));
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS trg_chat_messages_nao_apaga ON chat_messages`));
    await db.execute(sql.raw(`CREATE TRIGGER trg_chat_messages_nao_apaga BEFORE DELETE ON chat_messages
      FOR EACH ROW EXECUTE FUNCTION integra_chat_messages_nao_apaga()`));
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS trg_chat_messages_nao_trunca ON chat_messages`));
    await db.execute(sql.raw(`CREATE TRIGGER trg_chat_messages_nao_trunca BEFORE TRUNCATE ON chat_messages
      FOR EACH STATEMENT EXECUTE FUNCTION integra_chat_messages_nao_apaga()`));
    console.log("[CHAT-IMUTAVEL] trava de exclusão de mensagens ativa");
  } catch (e: any) {
    console.error("[CHAT-IMUTAVEL]", e?.message || e);
  }
}
