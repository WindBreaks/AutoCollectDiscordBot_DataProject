import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { ActivityType } from 'discord.js';

export function openDatabase(path) {
    const db = new DatabaseSync(path, { timeout: 5000 });
    db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
    return db;
}

export function recordPresence(db, guildId, presence) {
    if (presence.guild_id !== guildId || presence.status === 'offline') return;
    const userId = presence.user.id;
    const participant = db.prepare(
        'SELECT opted_in_at FROM participants WHERE guild_id = ? AND user_id = ?'
    ).get(guildId, userId);
    if (!participant) return;

    const insertGame = db.prepare('INSERT INTO games VALUES (?) ON CONFLICT DO NOTHING');
    const insertSession = db.prepare(`
        INSERT INTO game_sessions
            (guild_id, user_id, game_name, presence_created_at, started_at, start_source)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (guild_id, user_id, game_name, presence_created_at) DO NOTHING
    `);

    db.exec('BEGIN IMMEDIATE');
    try {
        for (const activity of presence.activities ?? []) {
            if (activity.type !== ActivityType.Playing) continue;
            const name = activity.name.trim();
            const createdAt = activity.created_at;
            if (!name || !Number.isSafeInteger(createdAt)) continue;
            const hasStart = Number.isSafeInteger(activity.timestamps?.start) &&
                activity.timestamps.start > 0;
            const startedAt = hasStart ? activity.timestamps.start : createdAt;
            if (Math.min(startedAt, createdAt) < participant.opted_in_at) continue;
            insertGame.run(name);
            insertSession.run(guildId, userId, name, createdAt, startedAt,
                hasStart ? 'game' : 'presence');
        }
        db.exec('COMMIT');
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}
