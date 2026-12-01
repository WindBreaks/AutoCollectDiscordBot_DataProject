import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
    Client, Events, GatewayIntentBits, GatewayDispatchEvents, MessageFlags, PermissionFlagsBits,
    Routes, SlashCommandBuilder,
} from 'discord.js';
import { clearSessions, closeInterruptedSessions, deleteSessionsByToken, endMissingSessions,
    minimumActivityMs, openDatabase, pauseDuration, recordPresence, saveBotHeartbeat } from './database.js';
import { boardMessage, stampBoardUpdate } from './board.js';
import { exportActivityCsv } from './export.js';

const { DISCORD_TOKEN: token, DISCORD_GUILD_ID: guildId, ACTIVITY_DB } = process.env;
if (!token || !/^\d{17,20}$/.test(guildId ?? '')) {
    throw new Error('Set DISCORD_TOKEN and DISCORD_GUILD_ID in .env.');
}
const path = ACTIVITY_DB || join(process.env.LOCALAPPDATA || homedir(),
    'discord-game-activity', 'activity.sqlite');
mkdirSync(dirname(path), { recursive: true });
const db = openDatabase(path);
closeInterruptedSessions(db, guildId);
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildPresences] });
const onlineSince = Date.now();
let connectionSince = onlineSince;
let pausedUntil = db.prepare('SELECT paused_until FROM activity_settings WHERE guild_id = ?')
    .get(guildId)?.paused_until ?? 0;
const noMentions = { parse: [] };
let boardBusy = false;
let shuttingDown = false;
let boardRefreshPending = false;
let forceBoardRefreshPending = false;
let lastBoardContent;
let presenceRefreshTimer;
const boardView = { sort: 'recent', page: 0 };
const pendingPresence = new Map();

function trackPresence(presence, options) {
    const userId = presence.user.id;
    const pendingStarts = pendingPresence.get(userId)?.pendingStarts ?? new Map();
    recordPresence(db, guildId, presence, { ...options, pendingStarts });
    if (pendingStarts.size) {
        pendingPresence.set(userId, { presence, options, pendingStarts });
    } else {
        pendingPresence.delete(userId);
    }
}

async function refreshBoard(force = false) {
    if (shuttingDown || !client.isReady()) return;
    if (boardBusy) {
        boardRefreshPending = true;
        forceBoardRefreshPending ||= force;
        return;
    }
    const board = db.prepare('SELECT * FROM activity_boards WHERE guild_id = ?').get(guildId);
    if (!board) return 'missing';
    const confirmedSince = Date.now() < pausedUntil ? connectionSince : Math.max(connectionSince, pausedUntil);
    const message = boardMessage(db, guildId, confirmedSince, { ...boardView, pausedUntil });
    const serialized = JSON.stringify(message);
    if (!force && lastBoardContent === serialized) return;
    boardBusy = true;
    try {
        const channel = await client.channels.fetch(board.channel_id);
        if (shuttingDown) return;
        await channel.messages.edit(board.message_id, { ...stampBoardUpdate(message), allowedMentions: noMentions });
        lastBoardContent = serialized;
        return 'updated';
    } catch (error) {
        if ([10003, 10008].includes(error.code)) {
            db.prepare('DELETE FROM activity_boards WHERE guild_id = ?').run(guildId);
            lastBoardContent = undefined;
            return 'missing';
        } else {
            console.error('Could not update activity board:', error.message);
            return 'failed';
        }
    } finally {
        boardBusy = false;
        if (boardRefreshPending) {
            boardRefreshPending = false;
            const forcePending = forceBoardRefreshPending;
            forceBoardRefreshPending = false;
            void refreshBoard(forcePending);
        }
    }
}

function observeCachedPresence(interaction) {
    if (Date.now() < pausedUntil) return;
    const presence = interaction.guild?.presences.cache.get(interaction.user.id);
    if (!presence) return;
    trackPresence({
        guild_id: guildId,
        user: { id: interaction.user.id },
        status: presence.status,
        activities: presence.activities.map(activity => ({
            name: activity.name, type: activity.type, created_at: activity.createdTimestamp,
            details: activity.details, state: activity.state, url: activity.url,
            timestamps: { start: activity.timestamps?.start?.getTime() },
        })),
    }, { onlineSince: Math.max(onlineSince, pausedUntil), snapshot: true });
}

const command = new SlashCommandBuilder().setName('activity').setDescription('Manage your game log')
    .addSubcommand(sub => sub.setName('share')
        .setDescription('Enable logging and show your current and future games on the server board'))
    .addSubcommand(sub => sub.setName('unshare')
        .setDescription('Remove your sessions from the public board and keep your private history'))
    .addSubcommand(sub => sub.setName('board')
        .setDescription('Post or find the live public game activity board'))
    .addSubcommand(sub => sub.setName('delete')
        .setDescription('Delete game sessions by token (Manage Server only)')
        .addStringOption(option => option.setName('tokens').setDescription('Session tokens separated by spaces or commas')
            .setRequired(true)))
    .addSubcommand(sub => sub.setName('opt-out')
        .setDescription('Stop logging and permanently delete your own game sessions'));

const databaseCommand = new SlashCommandBuilder().setName('database')
    .setDescription('Manage the activity database')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(sub => sub.setName('export')
        .setDescription('Download activity as CSV for Excel (Administrator only)'))
    .addSubcommand(sub => sub.setName('clear')
        .setDescription('Clear all sessions or sessions that started on a specific date')
        .addStringOption(option => option.setName('date').setDescription('YYYY-MM-DD, Bangkok time')))
    .addSubcommand(sub => sub.setName('update').setDescription('Refresh the live activity board now'))
    .addSubcommand(sub => sub.setName('pause')
        .setDescription('Pause recording activity for a period of time')
        .addStringOption(option => option.setName('time').setDescription('Duration, e.g. 30m, 2h, 1d')
            .setRequired(true)));

client.on(Events.ClientReady, async ready => {
    try {
        saveBotHeartbeat(db, guildId);
        const guild = await ready.guilds.fetch(guildId);
        await guild.commands.create(command.toJSON());
        await guild.commands.create(databaseCommand.toJSON());
        console.log(`Connected to server ${guildId}. /activity and /database are ready. Database: ${path}`);
        await refreshBoard();
    } catch (error) {
        console.error('Could not register /activity:', error.message);
    }
});

client.on(Events.Raw, packet => {
    if (shuttingDown || Date.now() < pausedUntil) return;
    const trackingSince = Math.max(onlineSince, pausedUntil);
    try {
        if (packet.t === GatewayDispatchEvents.PresenceUpdate && packet.d.guild_id === guildId) {
            trackPresence(packet.d, { onlineSince: trackingSince, automatic: true });
            if (!presenceRefreshTimer) {
                presenceRefreshTimer = setTimeout(() => {
                    presenceRefreshTimer = undefined;
                    void refreshBoard();
                }, 1500).unref();
            }
        } else if (packet.t === GatewayDispatchEvents.GuildCreate && packet.d.id === guildId) {
            for (const presence of packet.d.presences ?? []) {
                trackPresence({ ...presence, guild_id: guildId },
                    { onlineSince: trackingSince, snapshot: true, automatic: true });
            }
        }
    } catch (error) {
        console.error('Could not record presence:', error.message);
    }
});
client.on(Events.ShardDisconnect, () => {
    connectionSince = Date.now();
    pendingPresence.clear();
});
setInterval(() => {
    if (shuttingDown || !client.isReady()) return;
    try {
        saveBotHeartbeat(db, guildId);
    } catch (error) {
        console.error('Could not save bot heartbeat:', error.message);
    }
    void refreshBoard();
}, 15000).unref();
setInterval(() => void refreshBoard(true), 30 * 60 * 1000).unref();
setInterval(() => {
    const now = Date.now();
    if (shuttingDown || !client.isReady() || now < pausedUntil) return;
    try {
        let changed = endMissingSessions(db, guildId, now) > 0;
        for (const { presence, options, pendingStarts } of pendingPresence.values()) {
            if ([...pendingStarts.values()].some(candidate => now - candidate.firstSeenAt >= minimumActivityMs)) {
                trackPresence(presence, { ...options, now });
                changed = true;
            }
        }
        if (changed) void refreshBoard();
    } catch (error) {
        console.error('Could not close inactive sessions:', error.message);
    }
}, 1000).unref();

client.on(Events.InteractionCreate, async interaction => {
    if (shuttingDown) return;
    if ((interaction.isButton() || interaction.isStringSelectMenu()) &&
        interaction.guildId === guildId && interaction.customId.startsWith('activity-board:')) {
        const board = db.prepare('SELECT message_id FROM activity_boards WHERE guild_id = ?').get(guildId);
        if (board?.message_id !== interaction.message.id) return;
        try {
            const acknowledgement = interaction.deferUpdate();
            if (interaction.isStringSelectMenu()) {
                boardView.sort = interaction.values[0];
                boardView.page = 0;
            } else {
                boardView.page = Number(interaction.customId.split(':')[2]);
            }
            await acknowledgement;
            await refreshBoard();
        } catch (error) {
            console.error('Could not navigate activity board:', error.message);
        }
        return;
    }
    if (!interaction.isChatInputCommand() || !['activity', 'database'].includes(interaction.commandName) ||
        interaction.guildId !== guildId) return;

    const userId = interaction.user.id;
    const reply = message => interaction.reply({
        ...(typeof message === 'string' ? { content: message } : message),
        flags: MessageFlags.Ephemeral, allowedMentions: noMentions,
    });

    try {
        if (interaction.commandName === 'database') {
            if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
                await reply('You need Manage Server to use this command.');
                return;
            }
            switch (interaction.options.getSubcommand()) {
                case 'export': {
                    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
                        await reply('Only server administrators can export activity data.');
                        return;
                    }
                    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                    const exported = exportActivityCsv(db, guildId);
                    if (exported.buffer.length > (interaction.attachmentSizeLimit ?? 10 * 1024 * 1024)) {
                        await interaction.editReply('The export exceeds the attachment limit. Download the database through Railway CLI.');
                        return;
                    }
                    const date = new Date().toISOString().slice(0, 10);
                    await interaction.editReply({
                        content: `Exported ${exported.count} sessions. Open the CSV in Excel. Times use Bangkok (UTC+7). Blank duration means unknown. User IDs are saved as text.`,
                        files: [{ attachment: exported.buffer, name: `MDT-Activity-${date}.csv` }],
                        allowedMentions: noMentions,
                    });
                    return;
                }
                case 'clear': {
                    const date = interaction.options.getString('date');
                    const deleted = clearSessions(db, guildId, date);
                    if (deleted === null) {
                        await reply('Enter a valid date in YYYY-MM-DD format (Bangkok time).');
                        return;
                    }
                    boardView.page = 0;
                    pendingPresence.clear();
                    await reply(`Deleted ${deleted} session(s)${date ? ` for ${date} (Bangkok time)` : ''}.`);
                    void refreshBoard();
                    return;
                }
                case 'update': {
                    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                    const result = await refreshBoard(true);
                    await interaction.editReply({
                        updated: 'Activity board refreshed.',
                        missing: 'Run /activity board to post the activity board first.',
                        failed: 'Could not refresh the activity board. Check the bot’s channel permissions.',
                    }[result] ?? 'Activity board refresh queued.');
                    return;
                }
                case 'pause': {
                    const duration = pauseDuration(interaction.options.getString('time', true));
                    if (duration === null) {
                        await reply('Enter a positive duration such as 30m, 2h, or 1d.');
                        return;
                    }
                    const until = Date.now() + duration;
                    db.prepare(`
                        INSERT INTO activity_settings VALUES (?, ?)
                        ON CONFLICT (guild_id) DO UPDATE SET paused_until = excluded.paused_until
                    `).run(guildId, until);
                    pausedUntil = until;
                    pendingPresence.clear();
                    await reply(`Activity recording is paused until <t:${Math.floor(until / 1000)}:F>. It will resume automatically.`);
                    void refreshBoard();
                    return;
                }
            }
        }
        switch (interaction.options.getSubcommand()) {
            case 'share': {
                const now = Date.now();
                db.prepare(`
                    INSERT INTO participants (guild_id, user_id, opted_in_at, shared_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT (guild_id, user_id) DO UPDATE SET
                        shared_at = coalesce(participants.shared_at, excluded.shared_at)
                `).run(guildId, userId, now, now);
                db.prepare('DELETE FROM activity_opt_outs WHERE guild_id = ? AND user_id = ?')
                    .run(guildId, userId);
                observeCachedPresence(interaction);
                await reply('Your current and future game sessions can appear on the server board. Use /activity unshare to remove them.');
                void refreshBoard();
                break;
            }
            case 'unshare':
                db.prepare(`
                    INSERT INTO participants (guild_id, user_id, opted_in_at)
                    SELECT ?, ?, ? WHERE NOT EXISTS (
                        SELECT 1 FROM activity_opt_outs WHERE guild_id = ? AND user_id = ?
                    )
                    ON CONFLICT (guild_id, user_id) DO UPDATE SET shared_at = NULL
                `).run(guildId, userId, Date.now(), guildId, userId);
                await reply('Public sharing is off.');
                void refreshBoard();
                break;
            case 'board': {
                const board = db.prepare('SELECT * FROM activity_boards WHERE guild_id = ?').get(guildId);
                if (board) {
                    await reply(`Open the [live activity board](https://discord.com/channels/${guildId}/${board.channel_id}/${board.message_id}).`);
                    break;
                }
                if (boardBusy) {
                    await reply('The activity board is being created. Try again in a moment.');
                    break;
                }
                if (!interaction.channel?.isSendable() || interaction.channel.isThread()) {
                    await reply('Run /activity board in a server text channel.');
                    break;
                }
                if (!interaction.channel.permissionsFor(interaction.guild.roles.everyone)
                    ?.has(PermissionFlagsBits.ViewChannel)) {
                    await reply('Choose a text channel that everyone in the server can view.');
                    break;
                }
                boardBusy = true;
                try {
                    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                    const payload = boardMessage(db, guildId, connectionSince, { ...boardView, pausedUntil });
                    const serialized = JSON.stringify(payload);
                    const message = await interaction.channel.send({ ...stampBoardUpdate(payload), allowedMentions: noMentions });
                    db.prepare('INSERT INTO activity_boards VALUES (?, ?, ?)')
                        .run(guildId, message.channelId, message.id);
                    lastBoardContent = serialized;
                    await interaction.editReply(`[Live activity board posted](${message.url}).`);
                } catch (error) {
                    console.error('Could not post activity board:', error.message);
                    await interaction.editReply('Could not post the board. Check View Channel, Send Messages, and Embed Links for MDT_DB in this channel.').catch(() => {});
                } finally {
                    boardBusy = false;
                    if (boardRefreshPending) {
                        boardRefreshPending = false;
                        const forcePending = forceBoardRefreshPending;
                        forceBoardRefreshPending = false;
                        void refreshBoard(forcePending);
                    }
                }
                break;
            }
            case 'delete': {
                if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
                    await reply('You need Manage Server to delete sessions by token.');
                    break;
                }
                const result = deleteSessionsByToken(db, guildId, interaction.options.getString('tokens', true));
                if (result === null) {
                    await reply('Enter the 12-character tokens shown on the board, separated by spaces or commas.');
                    break;
                }
                await reply(`Deleted ${result.deleted} session(s). Tokens not found: ${result.missing}.`);
                void refreshBoard();
                break;
            }
            case 'opt-out':
                db.exec('BEGIN IMMEDIATE');
                try {
                    db.prepare('INSERT INTO activity_opt_outs VALUES (?, ?) ON CONFLICT DO NOTHING')
                        .run(guildId, userId);
                    db.prepare('DELETE FROM participants WHERE guild_id = ? AND user_id = ?')
                        .run(guildId, userId);
                    db.exec('COMMIT');
                } catch (error) {
                    db.exec('ROLLBACK');
                    throw error;
                }
                await reply('Game logging is disabled and your recorded sessions were deleted.');
                void refreshBoard();
                break;
        }
    } catch (error) {
        console.error('Activity command failed:', error.message);
        if (interaction.deferred && !interaction.replied) {
            await interaction.editReply('The command failed. Try again.').catch(() => {});
        } else if (!interaction.replied) {
            await reply('The activity command failed. Try again.').catch(() => {});
        }
    }
});

client.on(Events.Error, error => console.error('Discord client error:', error.message));
async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    const deadline = setTimeout(() => process.exit(0), 6000).unref();
    try {
        if (client.isReady()) closeInterruptedSessions(db, guildId, Date.now());
        const board = db.prepare('SELECT channel_id, message_id FROM activity_boards WHERE guild_id = ?')
            .get(guildId);
        if (board && client.token) {
            const message = boardMessage(db, guildId, connectionSince, { ...boardView, offline: true });
            await client.rest.patch(Routes.channelMessage(board.channel_id, board.message_id), {
                body: { ...stampBoardUpdate(message, Date.now(), true), allowed_mentions: noMentions },
                signal: AbortSignal.timeout(5000),
            });
            console.log('Activity board marked offline before shutdown.');
        }
    } catch (error) {
        console.error('Could not save sessions during shutdown:', error.message);
    } finally {
        clearTimeout(deadline);
        db.close();
        process.exit(0);
    }
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

try {
    await client.login(token);
} catch (error) {
    console.error('Discord login failed. Check the bot token and Presence Intent.', error.message);
    client.destroy();
    db.close();
    process.exitCode = 1;
}
