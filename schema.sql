CREATE TABLE IF NOT EXISTS participants (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    opted_in_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
) STRICT;

CREATE TABLE IF NOT EXISTS games (
    name TEXT PRIMARY KEY CHECK (length(trim(name)) > 0)
) STRICT;

CREATE TABLE IF NOT EXISTS game_sessions (
    session_id INTEGER PRIMARY KEY,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    game_name TEXT NOT NULL REFERENCES games(name),
    presence_created_at INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    start_source TEXT NOT NULL CHECK (start_source IN ('game', 'presence')),
    FOREIGN KEY (guild_id, user_id)
        REFERENCES participants(guild_id, user_id) ON DELETE CASCADE,
    UNIQUE (guild_id, user_id, game_name, presence_created_at)
) STRICT;

CREATE INDEX IF NOT EXISTS game_sessions_history
    ON game_sessions (guild_id, user_id, started_at DESC);
