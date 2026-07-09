/* Shared constants: map geometry, tasks, colors. Loaded by both the Node
   server (module.exports) and the browser (window.SHARED). */
(function (exports) {
  'use strict';

  exports.PLAYER_RADIUS = 22;
  exports.PLAYER_SPEED = 260;          // px per second
  exports.KILL_RANGE = 100;
  exports.USE_RANGE = 90;
  exports.REPORT_RANGE = 130;
  exports.VENT_RANGE = 70;
  exports.EMERGENCY_RANGE = 110;
  exports.VISION_CREW = 340;
  exports.VISION_IMPOSTOR = 460;
  exports.VISION_LIGHTS_OUT = 150;
  exports.MAX_PLAYERS = 12;
  exports.MIN_PLAYERS = 3;

  exports.COLORS = [
    { id: 'red',    hex: '#C51111', name: 'Red' },
    { id: 'blue',   hex: '#1338CE', name: 'Blue' },
    { id: 'green',  hex: '#117F2D', name: 'Green' },
    { id: 'pink',   hex: '#ED54BA', name: 'Pink' },
    { id: 'orange', hex: '#EF7D0D', name: 'Orange' },
    { id: 'yellow', hex: '#F3F558', name: 'Yellow' },
    { id: 'black',  hex: '#3F474E', name: 'Black' },
    { id: 'white',  hex: '#D6E0F0', name: 'White' },
    { id: 'purple', hex: '#6B2FBB', name: 'Purple' },
    { id: 'brown',  hex: '#71491E', name: 'Brown' },
    { id: 'cyan',   hex: '#38FEDC', name: 'Cyan' },
    { id: 'lime',   hex: '#50EF39', name: 'Lime' },
  ];

  // Walkable rectangles. Movement is legal while the player stays inside the
  // union of these. Rooms get labels; halls don't.
  exports.MAP = [
    { id: 'cafeteria',   name: 'Cafeteria',    x: 900,  y: 80,   w: 600, h: 440, room: true },
    { id: 'weapons',     name: 'Weapons',      x: 1660, y: 120,  w: 320, h: 280, room: true },
    { id: 'navigation',  name: 'Navigation',   x: 2140, y: 480,  w: 260, h: 320, room: true },
    { id: 'o2',          name: 'O2',           x: 1660, y: 520,  w: 240, h: 240, room: true },
    { id: 'shields',     name: 'Shields',      x: 1660, y: 880,  w: 320, h: 280, room: true },
    { id: 'storage',     name: 'Storage',      x: 1140, y: 880,  w: 320, h: 420, room: true },
    { id: 'electrical',  name: 'Electrical',   x: 760,  y: 880,  w: 280, h: 280, room: true },
    { id: 'lowerEngine', name: 'Lower Engine', x: 200,  y: 1000, w: 320, h: 300, room: true },
    { id: 'upperEngine', name: 'Upper Engine', x: 200,  y: 200,  w: 320, h: 300, room: true },
    { id: 'reactor',     name: 'Reactor',      x: 100,  y: 620,  w: 280, h: 260, room: true },
    { id: 'medbay',      name: 'MedBay',       x: 620,  y: 340,  w: 280, h: 280, room: true },
    { id: 'admin',       name: 'Admin',        x: 1340, y: 620,  w: 280, h: 220, room: true },

    { id: 'h_caf_weap',        x: 1500, y: 240,  w: 160, h: 90 },
    { id: 'h_weap_o2',         x: 1780, y: 400,  w: 90,  h: 120 },
    { id: 'h_o2_nav',          x: 1900, y: 600,  w: 240, h: 90 },
    { id: 'h_o2_shields',      x: 1780, y: 760,  w: 90,  h: 120 },
    { id: 'h_shields_storage', x: 1460, y: 980,  w: 200, h: 90 },
    { id: 'h_caf_storage',     x: 1250, y: 520,  w: 90,  h: 360 },
    { id: 'h_storage_elec',    x: 1040, y: 1000, w: 100, h: 90 },
    { id: 'h_elec_lower',      x: 520,  y: 1080, w: 240, h: 90 },
    { id: 'h_lower_reactor',   x: 220,  y: 880,  w: 90,  h: 120 },
    { id: 'h_reactor_upper',   x: 220,  y: 500,  w: 90,  h: 120 },
    { id: 'h_upper_medbay',    x: 520,  y: 380,  w: 100, h: 90 },
    { id: 'h_nav_shields_v',   x: 2200, y: 800,  w: 90,  h: 220 },
    { id: 'h_nav_shields_h',   x: 1980, y: 930,  w: 220, h: 90 },
  ];

  exports.WORLD = { w: 2500, h: 1400 };

  exports.EMERGENCY_BUTTON = { x: 1200, y: 300 };
  exports.SPAWN_CENTER = { x: 1200, y: 380 };

  // Vent networks: impostors hop between vents of the same net.
  exports.VENTS = [
    { id: 'v_elec',    net: 0, x: 980,  y: 920 },
    { id: 'v_medbay',  net: 0, x: 680,  y: 560 },
    { id: 'v_weapons', net: 1, x: 1930, y: 160 },
    { id: 'v_nav',     net: 1, x: 2350, y: 760 },
    { id: 'v_reactor', net: 2, x: 140,  y: 660 },
    { id: 'v_lower',   net: 2, x: 240,  y: 1260 },
    { id: 'v_shields', net: 3, x: 1930, y: 1120 },
    { id: 'v_admin',   net: 3, x: 1580, y: 660 },
  ];

  // Task stations. `type` picks the minigame on the client.
  exports.STATIONS = [
    { id: 'elec_wires',        room: 'Electrical',   x: 830,  y: 950,  type: 'wires',     name: 'Fix Wiring' },
    { id: 'storage_wires',     room: 'Storage',      x: 1220, y: 1240, type: 'wires',     name: 'Fix Wiring' },
    { id: 'nav_wires',         room: 'Navigation',   x: 2350, y: 540,  type: 'wires',     name: 'Fix Wiring' },
    { id: 'caf_download',      room: 'Cafeteria',    x: 1440, y: 150,  type: 'data',      name: 'Download Data' },
    { id: 'admin_upload',      room: 'Admin',        x: 1560, y: 700,  type: 'data',      name: 'Upload Data' },
    { id: 'admin_swipe',       room: 'Admin',        x: 1420, y: 790,  type: 'swipe',     name: 'Swipe Card' },
    { id: 'upper_fuel',        room: 'Upper Engine', x: 270,  y: 270,  type: 'fuel',      name: 'Fuel Engine' },
    { id: 'lower_fuel',        room: 'Lower Engine', x: 270,  y: 1240, type: 'fuel',      name: 'Fuel Engine' },
    { id: 'weap_asteroids',    room: 'Weapons',      x: 1830, y: 180,  type: 'asteroids', name: 'Clear Asteroids' },
    { id: 'shields_prime',     room: 'Shields',      x: 1840, y: 1090, type: 'shields',   name: 'Prime Shields' },
    { id: 'o2_keypad',         room: 'O2',           x: 1730, y: 590,  type: 'keypad',    name: 'Enter ID Code' },
    { id: 'reactor_manifolds', room: 'Reactor',      x: 180,  y: 730,  type: 'manifolds', name: 'Unlock Manifolds' },
    { id: 'medbay_scan',       room: 'MedBay',       x: 700,  y: 430,  type: 'scan',      name: 'Submit Scan' },
    { id: 'nav_course',        room: 'Navigation',   x: 2250, y: 720,  type: 'manifolds', name: 'Chart Course' },
  ];

  // Lights sabotage is repaired here (not a regular task).
  exports.LIGHTS_PANEL = { x: 960, y: 1050, room: 'Electrical' };

  exports.DEFAULT_SETTINGS = {
    impostors: 1,        // 1..3
    killCooldown: 25,    // seconds
    discussTime: 40,     // seconds
    voteTime: 30,        // seconds
    tasksPerPlayer: 5,   // 3..8
    emergencies: 1,      // emergency meetings per player
  };

  exports.pointInRect = function (px, py, r) {
    return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
  };

  exports.pointInMap = function (px, py) {
    var m = exports.MAP;
    for (var i = 0; i < m.length; i++) {
      if (exports.pointInRect(px, py, m[i])) return true;
    }
    return false;
  };

  // Player fits at (x,y) if center plus axis-aligned radius probes are all walkable.
  exports.canStand = function (x, y) {
    var r = exports.PLAYER_RADIUS - 6; // forgiving margin so doorways feel smooth
    return exports.pointInMap(x, y) &&
      exports.pointInMap(x - r, y) && exports.pointInMap(x + r, y) &&
      exports.pointInMap(x, y - r) && exports.pointInMap(x, y + r);
  };

  exports.roomAt = function (x, y) {
    var m = exports.MAP;
    for (var i = 0; i < m.length; i++) {
      if (m[i].room && exports.pointInRect(x, y, m[i])) return m[i].name;
    }
    return 'Hallway';
  };

  exports.dist = function (ax, ay, bx, by) {
    var dx = ax - bx, dy = ay - by;
    return Math.sqrt(dx * dx + dy * dy);
  };
})(typeof module !== 'undefined' && module.exports ? module.exports : (window.SHARED = {}));
