import assert from 'node:assert/strict';
import { ActivityType } from 'discord.js';
import { openDatabase, recordPresence } from './database.js';

const db = openDatabase(':memory:');
const guildId = '100000000000000001';
const userId = '200000000000000001';
const baseline = Date.parse('2026-01-01T00:00:00Z');
const count = () => db.prepare('SELECT count(*) AS total FROM game_sessions').get().total;

function check(label, expected, actual) {
    assert.deepEqual(actual, expected);
    console.log(`PASS | ${label} | expected ${JSON.stringify(expected)} | got ${JSON.stringify(actual)}`);
}

function presence(activities, guild = guildId) {
    return { guild_id: guild, user: { id: userId }, status: 'online', activities };
}

const game = {
    type: ActivityType.Playing, name: 'Demo Quest',
    created_at: baseline + 6000, timestamps: { start: baseline + 5000 },
};

recordPresence(db, guildId, presence([game]));
check('No opt-in', 0, count());
db.prepare('INSERT INTO participants VALUES (?, ?, ?)').run(guildId, userId, baseline);
recordPresence(db, guildId, presence([game], '100000000000000002'));
recordPresence(db, guildId, presence([{ ...game, type: ActivityType.Listening }]));
recordPresence(db, guildId, presence([{ ...game, timestamps: { start: baseline - 1 } }]));
check('Other server, listening, and pre-opt-in activity skipped', 0, count());

for (let index = 0; index < 10; index += 1) {
    const offset = index * 3600000;
    const event = presence([{
        ...game,
        name: index % 2 === 0 ? 'Demo Quest' : 'Demo Racing',
        created_at: game.created_at + offset,
        timestamps: index % 2 === 0 ? { start: game.timestamps.start + offset } : undefined,
    }]);
    recordPresence(db, guildId, event);
    recordPresence(db, guildId, event);
}
check('Create 10 sessions and ignore duplicate updates', 10, count());

const history = db.prepare(`
    SELECT s.session_id, s.user_id, g.name AS game,
           strftime('%Y-%m-%dT%H:%M:%fZ', s.started_at / 1000.0, 'unixepoch') AS started_utc,
           s.start_source
    FROM game_sessions AS s JOIN games AS g ON g.name = s.game_name
    WHERE s.guild_id = ? AND s.user_id = ?
    ORDER BY s.started_at
`).all(guildId, userId);
check('Read first game-provided start', '2026-01-01T00:00:05.000Z', history[0].started_utc);
check('Read fallback start source', 'presence', history[1].start_source);
console.table(history);

const sessionId = history[0].session_id;
const readStart = db.prepare('SELECT started_at FROM game_sessions WHERE session_id = ?');
const update = db.prepare('UPDATE game_sessions SET started_at = ? WHERE session_id = ?');
check('Before timestamp correction', baseline + 5000, readStart.get(sessionId).started_at);
update.run(baseline + 4000, sessionId);
check('Update timestamp correction', baseline + 4000, readStart.get(sessionId).started_at);

assert.throws(() => db.prepare(`
    INSERT INTO game_sessions
        (guild_id, user_id, game_name, presence_created_at, started_at, start_source)
    VALUES (?, ?, ?, ?, ?, ?)
`).run(guildId, '200000000000000002', 'Demo Quest', baseline, baseline, 'game'),
/FOREIGN KEY constraint failed/);
check('Invalid participant rejected and row count preserved', 10, count());

db.prepare('DELETE FROM game_sessions WHERE session_id = ?').run(sessionId);
check('Delete one session', 9, count());
db.prepare('DELETE FROM participants WHERE guild_id = ? AND user_id = ?').run(guildId, userId);
recordPresence(db, guildId, presence([game]));
check('Delete participant history and stop further logging', 0, count());
db.close();
