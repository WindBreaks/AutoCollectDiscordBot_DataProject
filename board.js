import { ButtonStyle, ComponentType, escapeMarkdown } from 'discord.js';

function duration(milliseconds) {
    const minutes = Math.floor(Math.max(milliseconds, 0) / 60000);
    if (minutes < 1) return '< 1 min';
    const hours = Math.floor(minutes / 60);
    return hours ? `${hours}h ${minutes % 60}m` : `${minutes} min`;
}

const timestamp = time => `<t:${Math.floor(time / 1000)}:f>`;

export function stampBoardUpdate(message, now = Date.now(), offline = false) {
    const time = Math.floor(now / 1000);
    const cadence = offline ? '' : ' · Updates every 30 minutes';
    const updateLine = `-# Last update: <t:${time}:T> (<t:${time}:R>)${cadence}`;
    const embed = message.embeds[0];
    embed.description = embed.description.replace('\n\n', `\n${updateLine}\n\n`);
    return message;
}

function sessionFields(session, connectionSince) {
    const before = session.played_before || session.started_at < (session.shared_at ?? 0);
    const active = session.first_seen_at !== null && session.ended_at === null;
    const start = before ? 'Started before tracking' : timestamp(session.started_at);
    let end = 'Unknown';
    let total = 'Unknown';

    if (active && session.last_seen_at >= connectionSince) {
        end = 'Still Playing';
        total = 'Still Playing';
    } else if (session.end_reason === 'bot_offline' || session.end_reason === 'bot_shutdown') {
        const reason = session.end_reason === 'bot_offline' ? 'Bot went offline' : 'Bot stopped';
        end = `${reason} · Last seen ${timestamp(session.ended_at)}`;
    } else if (session.ended_at !== null) {
        end = timestamp(session.ended_at);
        if (session.end_estimated) end += ' (detected)';
        if (!before) {
            total = duration(session.ended_at - session.started_at);
            if (session.end_estimated) total += ' estimated';
        }
    } else if (active) {
        end = 'Awaiting presence update';
    }

    const game = escapeMarkdown(session.game_name.replace(/[\s\u0000-\u001f]+/g, ' ').slice(0, 80))
        .replaceAll('<', '\\<');
    return [
        { name: 'Username', value: `<@${session.user_id}>` },
        { name: 'Activity', value: game },
        { name: 'Start', value: start },
        { name: 'End', value: end },
        { name: 'Time', value: total },
    ];
}

const pageSize = 4;
const sorts = {
    active: { label: 'Active first', order: 'active DESC, updated_at DESC' },
    recent: { label: 'Recently started', order: 'started_at DESC' },
    oldest: { label: 'Oldest first', order: 'started_at ASC' },
    game: { label: 'Game name (A–Z)', order: 'game_name COLLATE NOCASE ASC, started_at DESC' },
};

export function boardMessage(db, guildId, connectionSince = 0,
    { sort = 'recent', page = 0, pausedUntil = 0, offline = false } = {}) {
    if (!Object.hasOwn(sorts, sort)) sort = 'recent';
    const sharedSessions = `
        FROM game_sessions AS s
        JOIN participants AS p USING (guild_id, user_id)
        WHERE s.guild_id = ? AND p.shared_at IS NOT NULL AND s.first_seen_at IS NOT NULL
          AND (s.ended_at IS NULL OR s.ended_at >= p.shared_at)
    `;
    const { total } = db.prepare(`SELECT count(*) AS total ${sharedSessions}`).get(guildId);
    const lastPage = Math.max(0, Math.ceil(total / pageSize) - 1);
    page = Math.max(0, Math.min(page, lastPage));
    const rows = db.prepare(`
        SELECT s.*, p.shared_at, (s.ended_at IS NULL AND s.last_seen_at >= ?) AS active,
            coalesce(s.ended_at, s.last_seen_at) AS updated_at
        ${sharedSessions}
        ORDER BY ${sorts[sort].order}, s.session_id DESC
        LIMIT ? OFFSET ?
    `).all(connectionSince, guildId, pageSize, page * pageSize);
    const lines = rows.map(session => {
        const [user, ...details] = sessionFields(session, connectionSince);
        return [user.value, ...details.map(field => `**${field.name}:** ${field.value}`),
            `-# Token: \`${session.token}\``].join('\n');
    });
    const button = (name, label, target, disabled) => ({
        type: ComponentType.Button, style: ButtonStyle.Primary,
        custom_id: `activity-board:${name}:${target}`, label, disabled,
    });
    const trackingStatus = Date.now() < pausedUntil
        ? `🟡 **Tracking paused** · Resumes <t:${Math.floor(pausedUntil / 1000)}:R>`
        : '🟢 **Currently tracking**';
    const status = offline ? '🔴 **Currently offline**' : trackingStatus;
    return {
        content: null,
        embeds: [{
            title: 'Game Activity',
            color: 0x198754,
            description: `${status}\n\n${lines.join('\n\n') || 'No visible game sessions yet.'}`,
            footer: { text: `Page ${page + 1}/${lastPage + 1} · Total sessions: ${total}` },
        }],
        components: [{
            type: ComponentType.ActionRow,
            components: [{
                type: ComponentType.StringSelect,
                custom_id: 'activity-board:sort',
                placeholder: 'Sort by',
                options: Object.entries(sorts).map(([value, option]) => ({
                    value, label: option.label, default: value === sort,
                })),
            }],
        }, {
            type: ComponentType.ActionRow,
            components: [
                button('first', 'First', 0, page === 0),
                button('previous', 'Previous', Math.max(page - 1, 0), page === 0),
                button('next', 'Next', Math.min(page + 1, lastPage), page === lastPage),
                button('last', 'Last', lastPage, page === lastPage),
            ],
        }],
    };
}
