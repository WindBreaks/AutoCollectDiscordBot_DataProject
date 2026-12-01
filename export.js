const bangkokTime = milliseconds => milliseconds === null ? '' :
    new Date(milliseconds + 7 * 3600000).toISOString().slice(0, 19).replace('T', ' ');

function csvCell(value) {
    let text = String(value ?? '');
    // ป้องกัน Excel อ่านชื่อเกมที่ขึ้นต้นด้วยเครื่องหมายสูตรเป็นคำสั่ง
    if (/^[=+@\-\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
}

export function exportActivityCsv(db, guildId) {
    const sessions = db.prepare(`
        SELECT * FROM game_sessions WHERE guild_id = ?
        ORDER BY started_at DESC, session_id DESC
    `).all(guildId);
    const rows = [['Session ID', 'User ID', 'Activity', 'Start (Bangkok UTC+7)',
        'End (Bangkok UTC+7)', 'Time (minutes)', 'Status', 'Start information', 'Token']];
    for (const session of sessions) {
        const interrupted = Boolean(session.end_reason);
        const open = session.ended_at === null;
        const status = interrupted ? session.end_reason : open ? 'Open - unconfirmed' :
            session.end_estimated ? 'Ended - estimated' : 'Ended';
        const minutes = open || interrupted || session.played_before ? '' :
            Math.round(Math.max(0, session.ended_at - session.started_at) / 600) / 100;
        // รหัส Discord ต้องเป็นข้อความ เพื่อให้ Excel เก็บตัวเลขครบทุกหลัก
        rows.push([session.session_id, "'" + session.user_id, session.game_name,
            bangkokTime(session.started_at), bangkokTime(session.ended_at), minutes, status,
            session.played_before ? 'Started before tracking' : session.start_source, session.token]);
    }
    return { count: sessions.length,
        buffer: Buffer.from('\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n'), 'utf8') };
}
