import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { ActivityType } from 'discord.js';

const presenceGapMs = 60000;
export const minimumActivityMs = 30000;
const dayMs = 86400000;
const recordingApps = new Set(['outplayed', 'outplayed.tv', 'medal', 'medal.tv']);

function gameActivity(activity) {
    const name = activity.name?.trim();
    if (!name || !Number.isSafeInteger(activity.created_at)) return null;
    const app = name.toLowerCase();
    const twitch = activity.type === ActivityType.Streaming &&
        (app === 'twitch' || /^https?:\/\/(?:www\.|m\.)?twitch\.tv\//i.test(activity.url ?? ''));
    const recorder = activity.type === ActivityType.Playing && recordingApps.has(app);
    if (!twitch && !recorder) return activity.type === ActivityType.Playing
        ? { ...activity, name, direct: true } : null;

    const details = [activity.details, activity.state];
    const reportedGame = details.map(value => value?.trim()
        .match(/^(?:just played|(?:now\s+)?playing|streaming)\s*:?\s+(.+)$/i)?.[1]?.trim())
        .find(Boolean);
    // สำหรับ Twitch ช่อง state ใช้บอกหมวดเกม ส่วน details อาจเป็นชื่อสตรีมที่ตั้งเอง
    const category = reportedGame || (twitch ? activity.state?.trim() : '');
    const nonGame = /^(?:n\/a|none|unknown|just chatting|irl|music|art|talk shows & podcasts|special events)$/i;
    return { ...activity, name: category && !nonGame.test(category) ? category : 'N/A', direct: false };
}

export function clearSessions(db, guildId, date) {
    if (date === null) {
        return db.prepare('DELETE FROM game_sessions WHERE guild_id = ?').run(guildId).changes;
    }
    const start = Date.parse(`${date}T00:00:00+07:00`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(start) ||
        new Date(start + 7 * 3600000).toISOString().slice(0, 10) !== date) return null;
    return db.prepare(`
        DELETE FROM game_sessions WHERE guild_id = ? AND started_at >= ? AND started_at < ?
    `).run(guildId, start, start + dayMs).changes;
}

export function deleteSessionsByToken(db, guildId, input) {
    const tokens = [...new Set(input.trim().toUpperCase().split(/[\s,]+/))];
    if (tokens.some(token => !/^[0-9A-F]{12}$/.test(token))) return null;
    const lookup = db.prepare('SELECT * FROM game_sessions WHERE guild_id = ? AND token = ?');
    const remove = db.prepare('DELETE FROM game_sessions WHERE session_id = ?');
    const suppress = db.prepare(`
        INSERT INTO deleted_active_games VALUES (?, ?, ?, ?)
        ON CONFLICT (guild_id, user_id, game_name) DO UPDATE SET missing_since = excluded.missing_since
    `);
    db.exec('BEGIN IMMEDIATE');
    try {
        let deleted = 0;
        for (const token of tokens) {
            const session = lookup.get(guildId, token);
            if (!session) continue;
            if (session.first_seen_at !== null && session.ended_at === null) {
                suppress.run(guildId, session.user_id, session.game_name.toLowerCase(), session.missing_since);
            }
            deleted += remove.run(session.session_id).changes;
        }
        db.exec('COMMIT');
        return { deleted, missing: tokens.length - deleted };
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}

export function pauseDuration(value) {
    const match = /^(\d+)\s*([mhd])?$/i.exec(value.trim());
    if (!match) return null;
    const unit = (match[2] ?? 'm').toLowerCase();
    const duration = Number(match[1]) * { m: 60000, h: 3600000, d: dayMs }[unit];
    return Number.isSafeInteger(duration) && duration > 0 &&
        Number.isSafeInteger(Date.now() + duration) && Date.now() + duration <= 8640000000000000
        ? duration : null;
}

export function openDatabase(path) {
    const db = new DatabaseSync(path, { timeout: 5000 });
    db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
    if (!db.prepare("PRAGMA table_info('participants')").all().some(field => field.name === 'shared_at')) {
        db.exec(`
            BEGIN IMMEDIATE;
            ALTER TABLE participants ADD COLUMN shared_at INTEGER;
            ALTER TABLE game_sessions ADD COLUMN first_seen_at INTEGER;
            ALTER TABLE game_sessions ADD COLUMN last_seen_at INTEGER;
            ALTER TABLE game_sessions ADD COLUMN ended_at INTEGER;
            ALTER TABLE game_sessions ADD COLUMN played_before INTEGER NOT NULL DEFAULT 0
                CHECK (played_before IN (0, 1));
            ALTER TABLE game_sessions ADD COLUMN end_estimated INTEGER NOT NULL DEFAULT 0
                CHECK (end_estimated IN (0, 1));
            COMMIT;
        `);
    }
    if (!db.prepare("PRAGMA table_info('game_sessions')").all().some(field => field.name === 'missing_since')) {
        db.exec('ALTER TABLE game_sessions ADD COLUMN missing_since INTEGER');
    }
    if (!db.prepare("PRAGMA table_info('game_sessions')").all().some(field => field.name === 'token')) {
        db.exec('ALTER TABLE game_sessions ADD COLUMN token TEXT');
    }
    const sessionColumns = db.prepare("PRAGMA table_info('game_sessions')").all();
    if (!sessionColumns.some(field => field.name === 'end_reason')) {
        db.exec('ALTER TABLE game_sessions ADD COLUMN end_reason TEXT');
    }
    if (!sessionColumns.some(field => field.name === 'reported_created_at')) {
        db.exec('ALTER TABLE game_sessions ADD COLUMN reported_created_at INTEGER');
    }
    db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS game_sessions_token ON game_sessions (token);
        CREATE TRIGGER IF NOT EXISTS game_sessions_generate_token AFTER INSERT ON game_sessions
        WHEN NEW.token IS NULL
        BEGIN
            UPDATE game_sessions SET token = hex(randomblob(6)) WHERE session_id = NEW.session_id;
        END;
        UPDATE game_sessions SET token = hex(randomblob(6)) WHERE token IS NULL;
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS game_sessions_active ON game_sessions (guild_id, user_id)
        WHERE first_seen_at IS NOT NULL AND ended_at IS NULL`);
    db.exec(`CREATE INDEX IF NOT EXISTS game_sessions_missing ON game_sessions (guild_id, missing_since)
        WHERE missing_since IS NOT NULL AND ended_at IS NULL`);
    return db;
}

export function saveBotHeartbeat(db, guildId, now = Date.now()) {
    db.prepare(`
        INSERT INTO bot_heartbeat VALUES (?, ?)
        ON CONFLICT (guild_id) DO UPDATE SET last_online_at = excluded.last_online_at
    `).run(guildId, now);
}

export function closeInterruptedSessions(db, guildId, stoppedAt) {
    // ถ้าบอทปิดกะทันหัน ใช้เวลาล่าสุดที่บอทออนไลน์เป็นค่าประมาณ
    const reason = stoppedAt === undefined ? 'bot_offline' : 'bot_shutdown';
    const lastOnline = stoppedAt ?? db.prepare('SELECT last_online_at FROM bot_heartbeat WHERE guild_id = ?')
        .get(guildId)?.last_online_at;
    if (lastOnline === undefined) return;
    db.prepare(`
        UPDATE game_sessions SET ended_at = max(started_at, last_seen_at, ?),
            end_reason = ?, missing_since = NULL, end_estimated = 1
        WHERE guild_id = ? AND ended_at IS NULL AND last_seen_at IS NOT NULL
    `).run(lastOnline, reason, guildId);
}

export function endMissingSessions(db, guildId, now = Date.now()) {
    return db.prepare(`
        UPDATE game_sessions SET ended_at = max(started_at, missing_since), missing_since = NULL
        WHERE guild_id = ? AND ended_at IS NULL AND missing_since IS NOT NULL AND missing_since <= ?
    `).run(guildId, now - presenceGapMs).changes;
}

export function recordPresence(db, guildId, presence, { now = Date.now(), onlineSince = 0,
    snapshot = false, automatic = false, pendingStarts } = {}) {
    if (presence.guild_id !== guildId || !Array.isArray(presence.activities)) return;
    const userId = presence.user.id;
    const participant = db.prepare(
        'SELECT opted_in_at FROM participants WHERE guild_id = ? AND user_id = ?'
    ).get(guildId, userId);
    const games = presence.status === 'offline' ? [] : presence.activities
        .map(gameActivity).filter(Boolean).sort((left, right) => Number(right.direct) - Number(left.direct));
    const currentGames = new Set(games.map(game => game.name.toLowerCase()));
    if (pendingStarts) {
        for (const game of pendingStarts.keys()) {
            if (!currentGames.has(game)) pendingStarts.delete(game);
        }
    }
    if (!participant && (!automatic || !games.length || db.prepare(
        'SELECT 1 FROM activity_opt_outs WHERE guild_id = ? AND user_id = ?'
    ).get(guildId, userId))) {
        pendingStarts?.clear();
        return;
    }
    const optedInAt = participant?.opted_in_at ?? onlineSince;

    endMissingSessions(db, guildId, now);
    const active = db.prepare(`
        SELECT session_id, game_name FROM game_sessions
        WHERE guild_id = ? AND user_id = ? AND first_seen_at IS NOT NULL AND ended_at IS NULL
    `).all(guildId, userId);
    const deletedGames = db.prepare(`
        SELECT game_name, missing_since FROM deleted_active_games WHERE guild_id = ? AND user_id = ?
    `).all(guildId, userId);
    if (!games.length && !active.length && !deletedGames.length) return;

    const insertGame = db.prepare('INSERT INTO games VALUES (?) ON CONFLICT DO NOTHING');
    const insertSession = db.prepare(`
        INSERT INTO game_sessions (guild_id, user_id, game_name, presence_created_at,
            started_at, start_source, first_seen_at, last_seen_at, played_before, reported_created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (guild_id, user_id, game_name, presence_created_at) DO UPDATE SET
            first_seen_at = coalesce(game_sessions.first_seen_at, excluded.first_seen_at),
            last_seen_at = excluded.last_seen_at,
            played_before = CASE WHEN game_sessions.first_seen_at IS NULL
                THEN excluded.played_before ELSE game_sessions.played_before END
        WHERE game_sessions.ended_at IS NULL
    `);
    const previousSession = db.prepare(`
        SELECT presence_created_at, end_reason FROM game_sessions
        WHERE guild_id = ? AND user_id = ? AND game_name = ?
          AND (presence_created_at = ? OR reported_created_at = ?)
        ORDER BY session_id DESC LIMIT 1
    `);
    const endSession = db.prepare(`
        UPDATE game_sessions SET ended_at = max(started_at, coalesce(missing_since, ?)),
            end_estimated = CASE WHEN missing_since IS NULL THEN ? ELSE end_estimated END,
            missing_since = NULL
        WHERE session_id = ?
    `);
    const resumeSession = db.prepare(`
        UPDATE game_sessions SET last_seen_at = ?, missing_since = NULL, end_estimated = 0
        WHERE session_id = ?
    `);
    const markMissing = db.prepare(`
        UPDATE game_sessions SET missing_since = ?, end_estimated = ?
        WHERE session_id = ? AND missing_since IS NULL
    `);
    const switchedActivity = currentGames.size > 0 || (presence.status !== 'offline' &&
        presence.activities.some(activity => activity.type !== ActivityType.Custom &&
            activity.type !== ActivityType.Playing));

    db.exec('BEGIN IMMEDIATE');
    try {
        const suppressed = new Set();
        for (const game of deletedGames) {
            if ((game.missing_since !== null && now - game.missing_since >= presenceGapMs) ||
                (currentGames.size && !currentGames.has(game.game_name))) {
                db.prepare('DELETE FROM deleted_active_games WHERE guild_id = ? AND user_id = ? AND game_name = ?')
                    .run(guildId, userId, game.game_name);
                continue;
            }
            suppressed.add(game.game_name);
            db.prepare('UPDATE deleted_active_games SET missing_since = ? WHERE guild_id = ? AND user_id = ? AND game_name = ?')
                .run(currentGames.has(game.game_name) ? null : game.missing_since ?? now,
                    guildId, userId, game.game_name);
        }
        const recordedGames = new Set();
        for (const activity of games) {
            const name = activity.name.trim();
            const gameKey = name.toLowerCase();
            if (suppressed.has(gameKey)) {
                pendingStarts?.delete(gameKey);
                continue;
            }
            if (recordedGames.has(gameKey)) continue;
            recordedGames.add(gameKey);
            const existing = active.find(session => session.game_name.toLowerCase() === gameKey);
            if (existing) {
                // เปลี่ยนห้องหรือด่านในเกมเดิม ให้เก็บเวลาเริ่มเดิมไว้
                resumeSession.run(now, existing.session_id);
                pendingStarts?.delete(gameKey);
                continue;
            }
            let firstActivity = activity;
            let firstSeenAt = now;
            // รอให้เห็นเกมต่อเนื่องก่อนเขียนลง SQLite กันรายการจากการเปิดแล้วปิดทันที
            if (pendingStarts) {
                const candidate = pendingStarts.get(gameKey) ?? { activity, firstSeenAt: now };
                if (now - candidate.firstSeenAt < minimumActivityMs) {
                    pendingStarts.set(gameKey, candidate);
                    continue;
                }
                firstActivity = candidate.activity;
                firstSeenAt = candidate.firstSeenAt;
            }
            const createdAt = firstActivity.created_at;
            const hasStart = Number.isSafeInteger(firstActivity.timestamps?.start) &&
                firstActivity.timestamps.start > 0 && firstActivity.timestamps.start <= now;
            const startedAt = hasStart ? firstActivity.timestamps.start : createdAt;
            const playedBefore = Math.min(startedAt, createdAt) <
                Math.max(optedInAt, onlineSince);
            insertGame.run(name);
            db.prepare(`INSERT INTO participants (guild_id, user_id, opted_in_at, shared_at)
                VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(guildId, userId, optedInAt, optedInAt);
            const previous = previousSession.get(guildId, userId, name, createdAt, createdAt);
            const wasInterrupted = previous?.end_reason != null;
            // Discord อาจส่งเวลาเริ่มเดิมหลังบอทกลับมา จึงแยกเซสชันใหม่ด้วยเวลาที่เริ่มเห็นอีกครั้ง
            const presenceKey = wasInterrupted
                ? Math.max(firstSeenAt, previous.presence_created_at + 1)
                : previous?.presence_created_at ?? createdAt;
            insertSession.run(guildId, userId, name, presenceKey, startedAt,
                hasStart ? 'game' : 'presence', firstSeenAt, now, Number(playedBefore || wasInterrupted),
                presenceKey === createdAt ? null : createdAt);
            pendingStarts?.delete(gameKey);
        }
        for (const session of active) {
            if (!currentGames.has(session.game_name.toLowerCase())) {
                const close = switchedActivity ? endSession : markMissing;
                close.run(now, Number(snapshot || presence.status === 'offline'), session.session_id);
            }
        }
        db.exec('COMMIT');
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}
