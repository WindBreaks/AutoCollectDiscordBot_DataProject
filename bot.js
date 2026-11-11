import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
    Client, Events, GatewayIntentBits, GatewayDispatchEvents, MessageFlags, SlashCommandBuilder,
} from 'discord.js';
import { openDatabase, recordPresence } from './database.js';

const { DISCORD_TOKEN: token, DISCORD_GUILD_ID: guildId, ACTIVITY_DB } = process.env;
if (!token || !/^\d{17,20}$/.test(guildId ?? '')) {
    throw new Error('Set DISCORD_TOKEN and DISCORD_GUILD_ID in .env.');
}
const path = ACTIVITY_DB || join(process.env.LOCALAPPDATA || homedir(),
    'discord-game-activity', 'activity.sqlite');
mkdirSync(dirname(path), { recursive: true });
const db = openDatabase(path);
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildPresences] });

const command = new SlashCommandBuilder().setName('activity').setDescription('Manage your game log')
    .addSubcommand(sub => sub.setName('enable')
        .setDescription('Allow the bot to store your Discord user ID, games, and start times'))
    .addSubcommand(sub => sub.setName('history')
        .setDescription('Privately view your last 10 recorded game starts'))
    .addSubcommand(sub => sub.setName('delete')
        .setDescription('Stop logging and permanently delete your recorded game starts'));

client.on(Events.ClientReady, async ready => {
    try {
        const guild = await ready.guilds.fetch(guildId);
        await guild.commands.create(command.toJSON());
        console.log(`Connected to server ${guildId}. /activity is ready. Database: ${path}`);
    } catch (error) {
        console.error('Could not register /activity:', error.message);
    }
});

client.on(Events.Raw, packet => {
    if (packet.t !== GatewayDispatchEvents.PresenceUpdate) return;
    try {
        recordPresence(db, guildId, packet.d);
    } catch (error) {
        console.error('Could not record presence:', error.message);
    }
});

client.on(Events.InteractionCreate, async interaction => {
    if (!interaction.isChatInputCommand() || interaction.commandName !== 'activity' ||
        interaction.guildId !== guildId) return;

    const userId = interaction.user.id;
    const reply = content => interaction.reply({
        content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    });

    try {
        switch (interaction.options.getSubcommand()) {
            case 'enable':
                db.prepare('INSERT INTO participants VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
                    .run(guildId, userId, Date.now());
                await reply('Game logging is enabled for future visible activities. Use /activity delete to stop and erase your history.');
                break;
            case 'history': {
                const sessions = db.prepare(`
                    SELECT game_name, started_at, start_source FROM game_sessions
                    WHERE guild_id = ? AND user_id = ?
                    ORDER BY started_at DESC, session_id DESC LIMIT 10
                `).all(guildId, userId);
                const lines = sessions.map(session => {
                    const name = session.game_name.replace(/\s+/g, ' ').slice(0, 100);
                    const time = Math.floor(session.started_at / 1000);
                    const source = session.start_source === 'game' ? 'game start' : 'presence start';
                    return `<t:${time}:f> | ${name} (${source})`;
                });
                await reply(lines.join('\n') || 'No recorded games. Use /activity enable to start logging.');
                break;
            }
            case 'delete':
                db.prepare('DELETE FROM participants WHERE guild_id = ? AND user_id = ?')
                    .run(guildId, userId);
                await reply('Game logging is disabled and your recorded sessions were deleted.');
                break;
        }
    } catch (error) {
        console.error('Activity command failed:', error.message);
        if (!interaction.replied) {
            await reply('The activity command failed. Try again.').catch(() => {});
        }
    }
});

client.on(Events.Error, error => console.error('Discord client error:', error.message));
try {
    await client.login(token);
} catch (error) {
    console.error('Discord login failed. Check the bot token and Presence Intent.', error.message);
    client.destroy();
    db.close();
    process.exitCode = 1;
}
