# Discord Game Activity Tracker

โปรเจกต์วิชาฐานข้อมูลที่ใช้บอท Discord บันทึกว่าใครเล่นเกมอะไร เริ่มเมื่อไร และหยุดเมื่อไร บอทเก็บข้อมูลใน SQLite แล้วแสดงบนบอร์ดในเซิร์ฟเวอร์ เปิดบอร์ดด้วย `/activity board` เพื่อดูรายการ เรียงลำดับ หรือเปลี่ยนหน้า

## บอทนับเวลาอย่างไร

1. เมื่อ Discord แจ้งว่ามีคนเล่นเกม บอทรอให้เห็นสถานะเกมเดิมต่อเนื่อง **30 วินาที** ก่อนบันทึก ถ้าเกมหายก่อนครบเวลา ก็ไม่สร้างรายการ
2. ถ้าเปลี่ยนห้องหรือด่านแล้ว Discord ส่งเวลาเริ่มใหม่ บอทยังใช้เซสชันเดิม ตราบใดที่ยังเห็นว่าเป็นเกมเดียวกัน
3. ถ้าสถานะเกมหาย บอทรอ **1 นาที** เผื่อเกมเดิมกลับมา ถ้าไม่กลับมา จะใช้เวลาที่สถานะหายครั้งแรกเป็นเวลาจบ ถ้าเปลี่ยนเป็นเกมหรือกิจกรรมอื่นที่บอทรู้จัก บอทปิดเซสชันเดิมทันที
4. ถ้าเกมเริ่มก่อนบอทเห็นสถานะ บอร์ดแสดง **Started before tracking** ถ้าบอทหยุดกลางคัน บอร์ดแสดง **Bot went offline** หรือ **Bot stopped** และใช้ **Unknown** สำหรับเวลาที่เล่นทั้งหมด

บอทใช้สถานะที่สมาชิกแชร์ให้เซิร์ฟเวอร์เห็น สำหรับ Outplayed, Medal และ Twitch บอทพยายามอ่านชื่อเกมจากข้อมูลกิจกรรม ถ้าระบุชื่อไม่ได้จะแสดง **N/A** เวลาที่แอปเหล่านี้รายงานอาจเป็นเวลาของแอปหรือสตรีม

## ทดลองและนำเสนอ

เปิด PowerShell ในโฟลเดอร์โปรเจกต์ ติดตั้ง Node.js 24 ขึ้นไป แล้วรัน

```powershell
npm.cmd ci
npm.cmd run demo
```

เดโมใช้ฐานข้อมูลชั่วคราวและข้อมูลตัวอย่าง 10 เซสชัน ลำดับที่ใช้พูดตอนนำเสนอได้มีดังนี้

| ขั้น | สิ่งที่เปิดให้ดู | ประเด็นที่อธิบาย |
| --- | --- | --- |
| 1 | [schema.sql](schema.sql) | สมาชิกหนึ่งคนมีหลายเซสชันได้ และแต่ละเซสชันอ้างถึงเกมหนึ่งรายการ |
| 2 | [database.js](database.js) | เหตุผลที่รอ 30 วินาทีก่อนเพิ่มข้อมูล และวิธีรวมการเปลี่ยนห้องเป็นเซสชันเดิม |
| 3 | [demo.js](demo.js) และผลใน PowerShell | เพิ่ม 10 เซสชัน อ่านข้อมูลด้วย JOIN แก้เวลาเริ่ม และลบหนึ่งเซสชัน จากนั้นลองเพิ่มเซสชันที่อ้างถึงสมาชิกที่ไม่มีในฐานข้อมูล |
| 4 | บอร์ดจาก `/activity board` | แสดงผลที่คนในเซิร์ฟเวอร์เห็นจริง พร้อมตัวอย่างสถานะและการค้นเซสชันด้วย Token |

## โครงสร้างฐานข้อมูล

เลือก SQLite เพราะบอทหนึ่งตัวใช้ไฟล์เดียวได้และยังใช้ SQL, JOIN, foreign key และ transaction ได้ ในโปรเจกต์นี้ใช้ transaction ตอนเพิ่มเกมและเซสชัน เพื่อให้ทั้งสองรายการถูกบันทึกพร้อมกัน

```mermaid
erDiagram
    PARTICIPANTS ||--o{ GAME_SESSIONS : plays
    GAMES ||--o{ GAME_SESSIONS : identifies
    PARTICIPANTS {
        text guild_id PK
        text user_id PK
        integer opted_in_at
        integer shared_at
    }
    GAMES {
        text name PK
    }
    GAME_SESSIONS {
        integer session_id PK
        text guild_id FK
        text user_id FK
        text game_name FK
        integer started_at
        integer ended_at
        text token UK
    }
```

- `participants` ใช้รหัสเซิร์ฟเวอร์กับรหัสผู้ใช้เป็นคีย์คู่ `shared_at` จะว่างเมื่อสมาชิกเลือกเก็บประวัติไว้เป็นส่วนตัว
- `games` เก็บชื่อเกมที่เซสชันต่าง ๆ ใช้อ้างอิงร่วมกัน
- `game_sessions` เก็บเวลาเริ่ม เวลาจบ และ Token ของแต่ละเซสชัน `ended_at` จะว่างระหว่างที่เซสชันยังเปิดอยู่
- `activity_boards`, `activity_settings` และ `bot_heartbeat` เก็บตำแหน่งบอร์ด เวลาพักการบันทึก และเวลาล่าสุดที่บอทออนไลน์ ตารางอื่นใน [schema.sql](schema.sql) รองรับการหยุดเก็บข้อมูลและการลบเซสชันที่ยังเล่นอยู่

เวลาในฐานข้อมูลเป็น Unix milliseconds ส่วนรหัส Discord เก็บเป็นข้อความเพื่อรักษาตัวเลขทุกหลัก

## รันบอทในเซิร์ฟเวอร์ทดสอบ

1. สร้างแอปใน [Discord Developer Portal](https://discord.com/developers/applications) เปิด **Presence Intent** และติดตั้งบอทในเซิร์ฟเวอร์ทดสอบด้วย scopes `bot` และ `applications.commands`
2. คัดลอก `.env.example` เป็น `.env` แล้วใส่ `DISCORD_TOKEN` และ `DISCORD_GUILD_ID` เก็บไฟล์นี้ไว้ในเครื่อง
3. รัน `npm.cmd start` แล้วใช้ `/activity board` ในช่องที่บอทมีสิทธิ์ View Channel, Send Messages และ Embed Links
4. เปิดเกมที่ Discord แสดงเป็น Playing ค้างไว้อย่างน้อย 30 วินาที แล้วดูผลบนบอร์ด

บน Windows บอทเก็บไฟล์ไว้ที่ `%LOCALAPPDATA%\discord-game-activity\activity.sqlite` ตามค่าเริ่มต้น ส่วนบน Railway ให้ตั้ง `ACTIVITY_DB` เป็นพาธบน persistent volume และใช้ Node.js 24 ขึ้นไป [Railway Volumes](https://docs.railway.com/volumes/reference)

| คำสั่ง | ใช้ทำอะไร |
| --- | --- |
| `/activity board` | สร้างบอร์ดหรือเปิดลิงก์ไปยังบอร์ดเดิม |
| `/activity share` และ `/activity unshare` | เปิดหรือปิดการแสดงเซสชันของตัวเองบนบอร์ด |
| `/activity opt-out` | หยุดเก็บและลบประวัติของตัวเอง |
| `/activity delete tokens:` | ลบเซสชันตาม Token บนบอร์ด ต้องมีสิทธิ์ Manage Server |
| `/database clear` | ลบประวัติทั้งหมด หรือระบุ `date:` เป็นวันที่เริ่มเซสชันตามเวลาไทย ต้องมีสิทธิ์ Manage Server |
| `/database update` | รีเฟรชบอร์ดทันที ต้องมีสิทธิ์ Manage Server |
| `/database pause time:30m` | พักการบันทึก 30 นาที ต้องมีสิทธิ์ Manage Server |

## แหล่งอ้างอิงสำหรับสไลด์

- ข้อมูลกิจกรรมที่ Discord ส่งให้บอท เช่น ชื่อเกม ประเภท และเวลาเริ่ม [Discord Gateway Activity Object](https://discord.com/developers/docs/events/gateway-events#activity-object)
- สิทธิ์ที่ใช้รับการเปลี่ยนสถานะ [Discord Privileged Intents](https://support-dev.discord.com/hc/en-us/articles/6207308062871-What-are-Privileged-Intents)
- API ที่โปรเจกต์ใช้เปิดไฟล์ฐานข้อมูลและรัน SQL [Node.js SQLite API](https://nodejs.org/api/sqlite.html)
- วิธีที่ SQLite ตรวจความสัมพันธ์ระหว่างตาราง [SQLite Foreign Key Support](https://www.sqlite.org/foreignkeys.html)
