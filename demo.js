import assert from 'node:assert/strict';
import { ActivityType } from 'discord.js';
import { endMissingSessions, openDatabase, recordPresence } from './database.js';
import { boardMessage } from './board.js';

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
db.prepare('INSERT INTO participants (guild_id, user_id, opted_in_at) VALUES (?, ?, ?)')
    .run(guildId, userId, baseline);
recordPresence(db, guildId, presence([game], '100000000000000002'));
recordPresence(db, guildId, presence([{ ...game, type: ActivityType.Listening }]));
check('Other server and listening activity skipped', 0, count());

for (let index = 0; index < 10; index += 1) {
    const offset = index * 3600000;
    const event = presence([{
        ...game,
        name: index % 2 === 0 ? 'Demo Quest' : 'Demo Racing',
        created_at: game.created_at + offset,
        timestamps: index % 2 === 0 ? { start: game.timestamps.start + offset } : undefined,
    }]);
    const now = game.created_at + offset;
    recordPresence(db, guildId, event, { now });
    recordPresence(db, guildId, event, { now });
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

const boardValues = (...args) => boardMessage(...args).embeds[0].description;
const observedAt = baseline + 60000;
db.prepare('INSERT INTO participants VALUES (?, ?, ?, ?)').run(guildId, userId, baseline, null);
recordPresence(db, guildId, presence([game]), { now: observedAt, onlineSince: observedAt });
check('Private session excluded from public board', false, boardValues(db, guildId).includes('Demo Quest'));
db.prepare('UPDATE participants SET shared_at = ? WHERE guild_id = ? AND user_id = ?')
    .run(observedAt, guildId, userId);
const activeBoard = boardValues(db, guildId);
check('Already running game is marked Started before tracking', true,
    activeBoard.includes('**Start:** Started before tracking'));
check('Live board shows Still Playing for End and Time', true,
    activeBoard.includes('**End:** Still Playing\n**Time:** Still Playing'));
check('Disconnected session awaits new presence', true,
    boardValues(db, guildId, observedAt + 1).includes('Awaiting presence update'));
recordPresence(db, guildId, presence([]), { now: observedAt + 180000 });
endMissingSessions(db, guildId, observedAt + 240000);
const endedBoard = boardValues(db, guildId);
check('Stop records an end time and leaves unknown prior play duration', true,
    endedBoard.includes('**End:** <t:') && endedBoard.includes('**Time:** Unknown'));
const nextStart = observedAt + 240000;
recordPresence(db, guildId, presence([{ ...game, created_at: nextStart, timestamps: { start: nextStart } }]),
    { now: nextStart });
recordPresence(db, guildId, presence([]), { now: nextStart + 180000 });
endMissingSessions(db, guildId, nextStart + 240000);
check('Completed session keeps final duration', true,
    boardValues(db, guildId).includes('**Time:** 3 min'));
db.prepare('UPDATE participants SET shared_at = NULL WHERE guild_id = ? AND user_id = ?').run(guildId, userId);
check('Unshare removes public sessions', false, boardValues(db, guildId).includes('Demo Quest'));
db.close();
