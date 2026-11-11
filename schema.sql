CREATE TABLE IF NOT EXISTS participants (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    opted_in_at INTEGER NOT NULL,
    shared_at INTEGER,
    PRIMARY KEY (guild_id, user_id)
) STRICT;

CREATE TABLE IF NOT EXISTS games (
    name TEXT PRIMARY KEY CHECK (length(trim(name)) > 0)
) STRICT;

CREATE TABLE IF NOT EXISTS activity_opt_outs (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY (guild_id, user_id)
) STRICT;

CREATE TABLE IF NOT EXISTS game_sessions (
    session_id INTEGER PRIMARY KEY,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    game_name TEXT NOT NULL REFERENCES games(name),
    presence_created_at INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    start_source TEXT NOT NULL CHECK (start_source IN ('game', 'presence')),
    first_seen_at INTEGER,
    last_seen_at INTEGER,
    ended_at INTEGER,
    end_reason TEXT,
    reported_created_at INTEGER,
    missing_since INTEGER,
    token TEXT,
    played_before INTEGER NOT NULL DEFAULT 0 CHECK (played_before IN (0, 1)),
    end_estimated INTEGER NOT NULL DEFAULT 0 CHECK (end_estimated IN (0, 1)),
    FOREIGN KEY (guild_id, user_id)
        REFERENCES participants(guild_id, user_id) ON DELETE CASCADE,
    UNIQUE (guild_id, user_id, game_name, presence_created_at)
) STRICT;

CREATE INDEX IF NOT EXISTS game_sessions_history
    ON game_sessions (guild_id, user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS activity_boards (
    guild_id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    message_id TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS activity_settings (
    guild_id TEXT PRIMARY KEY,
    paused_until INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS bot_heartbeat (
    guild_id TEXT PRIMARY KEY,
    last_online_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS deleted_active_games (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    game_name TEXT NOT NULL,
    missing_since INTEGER,
    PRIMARY KEY (guild_id, user_id, game_name),
    FOREIGN KEY (guild_id, user_id) REFERENCES participants(guild_id, user_id) ON DELETE CASCADE
) STRICT;
