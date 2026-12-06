/**
 * Point Blank Mobile Server - Database & State Store
 * Manages accounts, player profiles, inventory, equipment, and room states.
 */

const fs = require("fs");
const path = require("path");

class PbDatabase {
  constructor() {
    this.users = new Map();
    this.rooms = new Map();
    this.nextRoomId = 1001;

    // Load static game definitions
    this.weapons = [];
    this.goods = {};
    this.titles = [];
    this.ranks = [];
    this.charas = [];

    this.initData();
    // Seed GM account (rank index 53 = "GM" in ranks.json, all weapons unlocked)
    const gm = this.getOrCreateUser("GM", "gm_sid");
    gm.stats.rank = 53;
    gm.isGM = true;
    gm.points = 99999999;
    gm.cash = 99999999; // PBC (PB COIN) - shown as the cash balance in the client
    gm.clanRank = "Leader";
    gm.inventory = Array.from(new Set([...gm.inventory, ...this.weapons.map(w => w.id || w.name).filter(Boolean)]));

    // Default server rooms
    const adminUser = this.getOrCreateUser("Commander", "host_admin_sid");
    // Default rooms on every Asia server
    for (const reg of PbDatabase.ASIA_SERVERS) {
      const n = reg.replace("asia", "Asia ");
      this.createRoom({ title: `💥 5v5 Deathmatch Burning Hall (${n})`, map: "BurningHall", mode: "dm", kills: 100, hostUser: adminUser, reg });
      this.createRoom({ title: `💣 8v8 Bomb Mission Luxville (${n})`, map: "Luxville", mode: "bomb", kills: 160, hostUser: adminUser, reg });
      this.createRoom({ title: `🤖 AI Bot Training (${n})`, map: "BurningHall", mode: "dm", kills: 100, ai: 1, enemies: 4, dif: 1, hostUser: adminUser, reg });
    }
    this.loadAccounts();
    setInterval(() => this.saveAccounts(), 30000).unref();
  }

  initData() {
    const dataDir = path.join(__dirname, "data");
    try {
      if (fs.existsSync(path.join(dataDir, "weapons.json"))) {
        this.weapons = JSON.parse(fs.readFileSync(path.join(dataDir, "weapons.json"), "utf8")).weapons || [];
      }
      if (fs.existsSync(path.join(dataDir, "goods.json"))) {
        this.goods = JSON.parse(fs.readFileSync(path.join(dataDir, "goods.json"), "utf8")).goods || {};
      }
      if (fs.existsSync(path.join(dataDir, "titles.json"))) {
        this.titles = JSON.parse(fs.readFileSync(path.join(dataDir, "titles.json"), "utf8")).titles || [];
      }
      if (fs.existsSync(path.join(dataDir, "ranks.json"))) {
        this.ranks = JSON.parse(fs.readFileSync(path.join(dataDir, "ranks.json"), "utf8")) || [];
      }
      if (fs.existsSync(path.join(dataDir, "charas.json"))) {
        this.charas = JSON.parse(fs.readFileSync(path.join(dataDir, "charas.json"), "utf8")).charas || [];
      }
    } catch (e) {
      console.warn("[!] Warning loading static data:", e.message);
    }
  }

  static ASIA_SERVERS = ["asia1", "asia2", "asia3", "asia4", "asia5"];

  // ---- Persistent player accounts (password hash + progress), stored as JSON at DATA_DIR ----
  accountsFile() {
    return path.join(process.env.DATA_DIR || path.join(__dirname, "data"), "accounts.json");
  }

  loadAccounts() {
    this.accounts = new Map(); // nick(lowercase) -> { nick, salt, hash, user }
    try {
      const raw = JSON.parse(fs.readFileSync(this.accountsFile(), "utf8"));
      for (const a of raw.accounts || []) {
        this.accounts.set(a.nick.toLowerCase(), a);
        const u = this.getOrCreateUser(a.nick, "restored");
        Object.assign(u, a.user || {}, { login: a.nick, nick: a.nick, sid: "restored" });
      }
      console.log(`[*] Loaded ${this.accounts.size} accounts from ${this.accountsFile()}`);
    } catch (e) {
      if (e.code !== "ENOENT") console.warn("[!] Could not load accounts:", e.message);
    }
  }

  saveAccounts() {
    try {
      const out = [];
      for (const a of this.accounts.values()) {
        const u = this.users.get(a.nick);
        if (u) a.user = { points: u.points, cash: u.cash, stats: u.stats, equip: u.equip, inventory: u.inventory, card: u.card, nc: u.nc, fx: u.fx };
        out.push(a);
      }
      const file = this.accountsFile();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify({ accounts: out }));
      fs.renameSync(tmp, file);
    } catch (e) {
      console.warn("[!] Could not save accounts:", e.message);
    }
  }

  hashPassword(pw, salt) {
    return require("crypto").scryptSync(String(pw), salt, 32).toString("hex");
  }

  // Returns { ok, error }. Nicknames: 3-16 letters/digits/underscore. Passwords: 4-16 chars.
  registerAccount(nick, pw) {
    nick = String(nick || "").trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(nick)) return { ok: false, error: "ID deve ter 3-16 letras, números ou _." };
    if (String(pw || "").length < 4 || String(pw).length > 16) return { ok: false, error: "Senha deve ter 4-16 caracteres." };
    if (this.isGMNick(nick) || this.accounts.has(nick.toLowerCase()) || ["commander", "admin", "system"].includes(nick.toLowerCase()))
      return { ok: false, error: "Este ID já está em uso." };
    this.users.delete(nick); // drop any placeholder profile created by a lookup of an unregistered nick
    const salt = require("crypto").randomBytes(16).toString("hex");
    this.accounts.set(nick.toLowerCase(), { nick, salt, hash: this.hashPassword(pw, salt) });
    return { ok: true };
  }

  // Returns the canonical nick on success, or null.
  checkAccount(nick, pw) {
    const a = this.accounts.get(String(nick || "").trim().toLowerCase());
    if (!a || pw === undefined || pw === null) return null;
    const h = Buffer.from(this.hashPassword(pw, a.salt), "hex"), e = Buffer.from(a.hash, "hex");
    return h.length === e.length && require("crypto").timingSafeEqual(h, e) ? a.nick : null;
  }

  // Reserved nickname + password check for the GM account (sha256, override with GM_PASSWORD_SHA256)
  static GM_NICK = "gm";
  static GM_PW_SHA256 = process.env.GM_PASSWORD_SHA256 || "b57ca5494845263f0ea97a43bea43a63c509f8f5fd29e75a0b178b3dcc52fa95";
  isGMNick(nick) {
    return String(nick || "").trim().toLowerCase() === PbDatabase.GM_NICK;
  }
  checkGMPassword(pw) {
    const h = require("crypto").createHash("sha256").update(String(pw || "")).digest("hex");
    return h === PbDatabase.GM_PW_SHA256;
  }

  getOrCreateUser(nickname, sid) {
    const cleanNick = this.isGMNick(nickname) ? "GM" : (nickname || "Player").trim();
    if (!this.users.has(cleanNick)) {
      const newUser = {
        sid: sid,
        login: cleanNick,
        nick: cleanNick,
        pos: Math.floor(Math.random() * 500) + 1,
        clan: "PointBlank_Legends",
        clanRank: "Leader",
        clanLv: 5,
        clanMark: 167839747,
        clanFx: 5,
        card: "3400084",
        ranked: null,
        nc: 1,
        fx: 5,
        stats: {
          exp: 154200,
          rank: 26, // Captain
          kills: 1420,
          deaths: 580,
          heads: 980,
          assists: 310,
          wins: 85,
          loses: 15,
          draws: 2,
          matches: 102,
          base: 100000,
          next: 200000
        },
        points: 500000,
        cash: 100000,
        equip: {
          "1": "aug",        // Primary: AUG A3
          "2": "k5",         // Secondary: K-5 Pistol
          "3": "301004",     // Melee: Fang Blade / Dual Knife
          "4": "k400",       // Throw: K-400 Grenade
          "5": "508001",
          red: "viperred",   // Red Team Character
          blue: "hide",      // Blue Team Character
          Beret: "2700004",  // Champion Beret
          Facegear: "800019",
          namecard: "3400084"
        },
        inventory: [
          "aug", "m4a1", "ak47", "k2", "kriss", "cheytac", "p90", "m1887",
          "k5", "301004", "k400", "viperred", "tarantula", "hide", "acidpol", "leopard",
          "2700004", "800019"
        ]
      };
      this.users.set(cleanNick, newUser);
    }

    const user = this.users.get(cleanNick);
    user.sid = sid;
    return user;
  }

  createRoom({ title, map, mode, kills, time, ai, enemies, dif, pw, lock, obs, joinBlock, balance, sp, hostUser, reg }) {
    const roomId = this.nextRoomId++;
    const isAi = ai ? 1 : 0;
    const enemyCount = Number(enemies) || (isAi ? 4 : 0);
    const roomDif = Number(dif) || 1;
    const hostTeam = 0;
    const bots = isAi ? [0, enemyCount] : [0, 0];

    const room = {
      id: roomId,
      title: title || `Room #${roomId}`,
      map: map || "BurningHall",
      mode: mode || "dm",
      kills: Number(kills) || 100,
      time: Number(time) || 10,
      state: "Esperando", // Esperando = Waiting, Jogando = Playing
      pw: pw || false,
      lock: lock || { p: true, s: true, m: true, t: true, rpg: false },
      obs: obs || { tp: false, fc: false, en: false, hp: false },
      joinBlock: !!joinBlock,
      balance: balance !== undefined ? balance : 1,
      sp: sp || "",
      srv: null,
      cfr: false,
      tag: null,
      ban: [],
      ai: isAi,
      enemies: enemyCount,
      dif: roomDif,
      bots: bots,
      closed: [new Array(8).fill(false), new Array(8).fill(false)],
      nov: true,
      players: 1,
      host: hostUser.sid,
      hostNick: hostUser.nick,
      reg: reg || "asia1",
      slots: [
        {
          id: hostUser.sid,
          sid: hostUser.sid,
          nick: hostUser.nick,
          team: hostTeam,
          ready: true,
          host: true,
          chara: hostUser.equip?.red || hostUser.chara || "redbulls",
          weapon: hostUser.equip?.[1] || hostUser.weapon || "aug",
          pos: hostUser.pos || 1,
          rank: hostUser.stats?.rank || 26,
          card: hostUser.card || "",
          nc: hostUser.nc || 0,
          fx: hostUser.fx || 0
        }
      ],
      score: { red: 0, blue: 0 },
      createdAt: Date.now()
    };
    this.rooms.set(roomId, room);
    return room;
  }

  joinRoom(roomId, user) {
    const room = this.rooms.get(Number(roomId));
    if (!room) return null;
    let existing = room.slots.find(s => s.sid === user.sid || s.id === user.sid || s.nick === user.nick);
    if (existing) {
      existing.id = user.sid;
      existing.sid = user.sid;
      return room;
    }
    if (room.slots.length >= 16) {
      return null;
    }

    // Auto-balance teams (0 = Red, 1 = Blue)
    const redCount = room.slots.filter(s => s.team === 0).length;
    const blueCount = room.slots.filter(s => s.team === 1).length;
    const team = redCount <= blueCount ? 0 : 1;

    room.slots.push({
      id: user.sid,
      sid: user.sid,
      nick: user.nick,
      team: team,
      ready: false,
      host: false,
      chara: team === 0 ? (user.equip?.red || "redbulls") : (user.equip?.blue || "acidpol"),
      weapon: user.equip?.[1] || user.weapon || "aug",
      pos: user.pos || 1,
      rank: user.stats?.rank || 26,
      card: user.card || "",
      nc: user.nc || 0,
      fx: user.fx || 0
    });
    room.players = room.slots.length;
    return room;
  }

  leaveRoom(userSid) {
    for (const [roomId, room] of this.rooms.entries()) {
      const idx = room.slots.findIndex(s => s.sid === userSid || s.id === userSid);
      if (idx !== -1) {
        const wasHost = room.slots[idx].host;
        room.slots.splice(idx, 1);
        room.players = room.slots.length;

        if (room.slots.length === 0) {
          this.rooms.delete(roomId);
          return { roomId, closed: true };
        } else if (wasHost) {
          room.slots[0].host = true;
          room.slots[0].ready = true;
          room.host = room.slots[0].id || room.slots[0].sid;
          room.hostNick = room.slots[0].nick;
        }
        return { roomId, closed: false, room };
      }
    }
    return null;
  }

  getRoomByUser(userSid) {
    for (const room of this.rooms.values()) {
      if (room.slots.some(s => s.sid === userSid || s.id === userSid)) {
        return room;
      }
    }
    return null;
  }

  getRoomList() {
    return Array.from(this.rooms.values()).map(r => ({
      id: r.id,
      title: r.title,
      map: r.map,
      kills: r.kills,
      time: r.time,
      state: r.state,
      mode: r.mode,
      pw: r.pw,
      lock: r.lock,
      obs: r.obs,
      joinBlock: r.joinBlock,
      balance: r.balance,
      sp: r.sp,
      srv: r.srv,
      cfr: r.cfr,
      tag: r.tag,
      ban: r.ban,
      ai: r.ai ? 1 : 0,
      enemies: r.enemies || 4,
      dif: r.dif || 1,
      bots: r.bots || [0, 0],
      nov: r.nov,
      players: r.players,
      host: r.host,
      hostNick: r.hostNick,
      reg: r.reg
    }));
  }
}

module.exports = new PbDatabase();
