// Grand Victorian AI Manor — Non-Grid Winged Castle 12-Room Multi-Loop 2D Map (2600 x 1860 px)
export const WORLD_W = 2600;
export const WORLD_H = 1860;
export const WALL_THICK = 24;

// 12 asymmetric winged castle rooms with L/T corridors, arched bridges & carved exterior courtyards!
export const ROOMS = [
  {
    "id": "observatory",
    "name": "星空观象台",
    "x": 80,
    "y": 100,
    "w": 460,
    "h": 460,
    "floor": "wood_dark",
    "accent": "#a78bfa"
  },
  {
    "id": "library",
    "name": "古典图书馆",
    "x": 860,
    "y": 40,
    "w": 800,
    "h": 420,
    "floor": "wood_dark",
    "accent": "#c084fc",
    "zones": [
      {
        "x": 860,
        "y": 40,
        "w": 800,
        "h": 420
      },
      {
        "x": 1660,
        "y": 220,
        "w": 200,
        "h": 180
      }
    ]
  },
  {
    "id": "kitchen",
    "name": "庄园厨房",
    "x": 1860,
    "y": 80,
    "w": 580,
    "h": 460,
    "floor": "tile_check",
    "accent": "#fb923c"
  },
  {
    "id": "conservatory",
    "name": "玻璃花房",
    "x": 2060,
    "y": 540,
    "w": 480,
    "h": 480,
    "floor": "garden",
    "accent": "#34d399"
  },
  {
    "id": "gallery",
    "name": "肖像画廊",
    "x": 540,
    "y": 320,
    "w": 320,
    "h": 1000,
    "floor": "wood_warm",
    "accent": "#f472b6",
    "labelPos": [
      700,
      960
    ]
  },
  {
    "id": "dining",
    "name": "红毯宴会厅",
    "x": 920,
    "y": 620,
    "w": 740,
    "h": 580,
    "floor": "carpet_red",
    "accent": "#d4ae6a",
    "labelPos": [
      1290,
      1140
    ],
    "zones": [
      {
        "x": 1140,
        "y": 460,
        "w": 300,
        "h": 160
      },
      {
        "x": 860,
        "y": 780,
        "w": 60,
        "h": 220
      },
      {
        "x": 920,
        "y": 620,
        "w": 740,
        "h": 580
      }
    ]
  },
  {
    "id": "lounge",
    "name": "雪茄会客厅",
    "x": 1660,
    "y": 540,
    "w": 400,
    "h": 560,
    "floor": "wood_warm",
    "accent": "#f59e0b"
  },
  {
    "id": "chapel",
    "name": "古堡礼拜堂",
    "x": 2060,
    "y": 1020,
    "w": 480,
    "h": 460,
    "floor": "stone",
    "accent": "#818cf8"
  },
  {
    "id": "study",
    "name": "壁炉书房",
    "x": 60,
    "y": 920,
    "w": 480,
    "h": 620,
    "floor": "wood_warm",
    "accent": "#38bdf8"
  },
  {
    "id": "garden",
    "name": "月光后花园",
    "x": 540,
    "y": 1320,
    "w": 820,
    "h": 480,
    "floor": "garden",
    "accent": "#4ade80",
    "labelPos": [
      950,
      1740
    ],
    "zones": [
      {
        "x": 1080,
        "y": 1200,
        "w": 280,
        "h": 120
      },
      {
        "x": 540,
        "y": 1320,
        "w": 820,
        "h": 480
      }
    ]
  },
  {
    "id": "cellar",
    "name": "幽暗地窖",
    "x": 1360,
    "y": 1200,
    "w": 540,
    "h": 540,
    "floor": "stone",
    "accent": "#94a3b8",
    "zones": [
      {
        "x": 1660,
        "y": 1100,
        "w": 240,
        "h": 100
      },
      {
        "x": 1360,
        "y": 1200,
        "w": 540,
        "h": 540
      }
    ]
  },
  {
    "id": "electric",
    "name": "配电室",
    "x": 1900,
    "y": 1480,
    "w": 520,
    "h": 340,
    "floor": "metal",
    "accent": "#facc15"
  },
  {
    "id": "tea_room",
    "name": "古董茶室",
    "x": 80,
    "y": 560,
    "w": 460,
    "h": 360,
    "floor": "wood_warm",
    "accent": "#f4a261"
  }
];

// Guaranteed obstacle-free standing anchor inside each room
export const ROOM_ANCHORS = {
  "星空观象台": {
    "x": 410,
    "y": 380
  },
  "古典图书馆": {
    "x": 1290,
    "y": 350
  },
  "庄园厨房": {
    "x": 2140,
    "y": 420
  },
  "玻璃花房": {
    "x": 2290,
    "y": 780
  },
  "肖像画廊": {
    "x": 700,
    "y": 920
  },
  "红毯宴会厅": {
    "x": 1290,
    "y": 1090
  },
  "雪茄会客厅": {
    "x": 1840,
    "y": 930
  },
  "古堡礼拜堂": {
    "x": 2300,
    "y": 1250
  },
  "壁炉书房": {
    "x": 370,
    "y": 1110
  },
  "月光后花园": {
    "x": 960,
    "y": 1530
  },
  "幽暗地窖": {
    "x": 1630,
    "y": 1320
  },
  "配电室": {
    "x": 2160,
    "y": 1640
  },
  "古董茶室": {
    "x": 310,
    "y": 740
  }
};

// Watertight stepped castle perimeter + staggered interior walls with 140px doorways + stealth cover props
export const WALLS = [
  {
    "id": "ext_h_2_43",
    "x": 848,
    "y": 28,
    "w": 824,
    "h": 24
  },
  {
    "id": "ext_h_4_93",
    "x": 1848,
    "y": 68,
    "w": 604,
    "h": 24
  },
  {
    "id": "ext_h_5_4",
    "x": 68,
    "y": 88,
    "w": 484,
    "h": 24
  },
  {
    "id": "ext_h_11_83",
    "x": 1648,
    "y": 208,
    "w": 224,
    "h": 24
  },
  {
    "id": "ext_h_16_27",
    "x": 528,
    "y": 308,
    "w": 344,
    "h": 24
  },
  {
    "id": "ext_h_20_83",
    "x": 1648,
    "y": 388,
    "w": 224,
    "h": 24
  },
  {
    "id": "ext_h_23_43",
    "x": 848,
    "y": 448,
    "w": 304,
    "h": 24
  },
  {
    "id": "ext_h_23_72",
    "x": 1428,
    "y": 448,
    "w": 244,
    "h": 24
  },
  {
    "id": "ext_h_27_83",
    "x": 1648,
    "y": 528,
    "w": 224,
    "h": 24
  },
  {
    "id": "ext_h_27_122",
    "x": 2428,
    "y": 528,
    "w": 124,
    "h": 24
  },
  {
    "id": "in_obs_tea_0",
    "x": 68,
    "y": 548,
    "w": 172,
    "h": 24
  },
  {
    "id": "in_obs_tea_end",
    "x": 380,
    "y": 548,
    "w": 172,
    "h": 24
  },
  {
    "id": "ext_v_4_28",
    "x": 68,
    "y": 548,
    "w": 24,
    "h": 384
  },
  {
    "id": "ext_h_31_46",
    "x": 908,
    "y": 608,
    "w": 244,
    "h": 24
  },
  {
    "id": "ext_h_31_72",
    "x": 1428,
    "y": 608,
    "w": 244,
    "h": 24
  },
  {
    "id": "ext_h_39_43",
    "x": 848,
    "y": 768,
    "w": 84,
    "h": 24
  },
  {
    "id": "in_tea_stu_0",
    "x": 48,
    "y": 908,
    "w": 192,
    "h": 24
  },
  {
    "id": "in_tea_stu_end",
    "x": 380,
    "y": 908,
    "w": 172,
    "h": 24
  },
  {
    "id": "ext_h_50_43",
    "x": 848,
    "y": 988,
    "w": 84,
    "h": 24
  },
  {
    "id": "ext_h_55_95",
    "x": 1888,
    "y": 1088,
    "w": 184,
    "h": 24
  },
  {
    "id": "ext_h_60_46",
    "x": 908,
    "y": 1188,
    "w": 184,
    "h": 24
  },
  {
    "id": "ext_h_66_43",
    "x": 848,
    "y": 1308,
    "w": 244,
    "h": 24
  },
  {
    "id": "ext_h_74_95",
    "x": 1888,
    "y": 1468,
    "w": 184,
    "h": 24
  },
  {
    "id": "ext_h_74_121",
    "x": 2408,
    "y": 1468,
    "w": 144,
    "h": 24
  },
  {
    "id": "ext_h_77_3",
    "x": 48,
    "y": 1528,
    "w": 504,
    "h": 24
  },
  {
    "id": "ext_h_87_68",
    "x": 1348,
    "y": 1728,
    "w": 564,
    "h": 24
  },
  {
    "id": "ext_h_90_27",
    "x": 528,
    "y": 1788,
    "w": 844,
    "h": 24
  },
  {
    "id": "ext_h_91_95",
    "x": 1888,
    "y": 1808,
    "w": 544,
    "h": 24
  },
  {
    "id": "ext_v_3_46",
    "x": 48,
    "y": 908,
    "w": 24,
    "h": 644
  },
  {
    "id": "ext_v_4_5",
    "x": 68,
    "y": 88,
    "w": 24,
    "h": 484
  },
  {
    "id": "ext_v_27_5",
    "x": 528,
    "y": 88,
    "w": 24,
    "h": 244
  },
  {
    "id": "in_tea_gal_0",
    "x": 528,
    "y": 548,
    "w": 24,
    "h": 112
  },
  {
    "id": "in_tea_gal_end_top",
    "x": 528,
    "y": 800,
    "w": 24,
    "h": 18
  },
  {
    "id": "win_tea_gal",
    "x": 528,
    "y": 818,
    "w": 24,
    "h": 96,
    "transparent": true,
    "vertical": true,
    "label": "茶室花窗"
  },
  {
    "id": "in_tea_gal_end_bot",
    "x": 528,
    "y": 914,
    "w": 24,
    "h": 18
  },
  {
    "id": "ext_v_27_77",
    "x": 528,
    "y": 1528,
    "w": 24,
    "h": 284
  },
  {
    "id": "ext_v_43_2",
    "x": 848,
    "y": 28,
    "w": 24,
    "h": 304
  },
  {
    "id": "ext_v_43_23",
    "x": 848,
    "y": 448,
    "w": 24,
    "h": 344
  },
  {
    "id": "ext_v_43_50",
    "x": 848,
    "y": 988,
    "w": 24,
    "h": 344
  },
  {
    "id": "ext_v_46_31",
    "x": 908,
    "y": 608,
    "w": 24,
    "h": 184
  },
  {
    "id": "ext_v_46_50",
    "x": 908,
    "y": 988,
    "w": 24,
    "h": 224
  },
  {
    "id": "ext_v_54_60",
    "x": 1068,
    "y": 1188,
    "w": 24,
    "h": 144
  },
  {
    "id": "ext_v_57_23",
    "x": 1128,
    "y": 448,
    "w": 24,
    "h": 184
  },
  {
    "id": "ext_v_68_87",
    "x": 1348,
    "y": 1728,
    "w": 24,
    "h": 84
  },
  {
    "id": "ext_v_72_23",
    "x": 1428,
    "y": 448,
    "w": 24,
    "h": 184
  },
  {
    "id": "ext_v_83_2",
    "x": 1648,
    "y": 28,
    "w": 24,
    "h": 204
  },
  {
    "id": "ext_v_83_20",
    "x": 1648,
    "y": 388,
    "w": 24,
    "h": 84
  },
  {
    "id": "ext_v_83_27",
    "x": 1648,
    "y": 528,
    "w": 24,
    "h": 104
  },
  {
    "id": "ext_v_93_4",
    "x": 1848,
    "y": 68,
    "w": 24,
    "h": 164
  },
  {
    "id": "ext_v_93_20",
    "x": 1848,
    "y": 388,
    "w": 24,
    "h": 164
  },
  {
    "id": "ext_v_95_55",
    "x": 1888,
    "y": 1088,
    "w": 24,
    "h": 404
  },
  {
    "id": "ext_v_95_87",
    "x": 1888,
    "y": 1728,
    "w": 24,
    "h": 104
  },
  {
    "id": "ext_v_103_55",
    "x": 2048,
    "y": 1088,
    "w": 24,
    "h": 404
  },
  {
    "id": "ext_v_121_74",
    "x": 2408,
    "y": 1468,
    "w": 24,
    "h": 364
  },
  {
    "id": "ext_v_122_4",
    "x": 2428,
    "y": 68,
    "w": 24,
    "h": 484
  },
  {
    "id": "ext_v_127_27",
    "x": 2528,
    "y": 528,
    "w": 24,
    "h": 964
  },
  {
    "id": "in_obs_gal_0",
    "x": 528,
    "y": 320,
    "w": 24,
    "h": 50
  },
  {
    "id": "in_obs_gal_end",
    "x": 528,
    "y": 510,
    "w": 24,
    "h": 50
  },
  {
    "id": "in_gal_din_0",
    "x": 848,
    "y": 780,
    "w": 24,
    "h": 40
  },
  {
    "id": "in_gal_din_end",
    "x": 848,
    "y": 960,
    "w": 24,
    "h": 40
  },
  {
    "id": "in_gal_stu_0",
    "x": 528,
    "y": 920,
    "w": 24,
    "h": 120
  },
  {
    "id": "in_gal_stu_end",
    "x": 528,
    "y": 1180,
    "w": 24,
    "h": 140
  },
  {
    "id": "in_gal_gar_0",
    "x": 540,
    "y": 1308,
    "w": 90,
    "h": 24
  },
  {
    "id": "in_gal_gar_end",
    "x": 770,
    "y": 1308,
    "w": 90,
    "h": 24
  },
  {
    "id": "in_lib_din_0",
    "x": 1140,
    "y": 448,
    "w": 80,
    "h": 24
  },
  {
    "id": "in_lib_din_end",
    "x": 1360,
    "y": 448,
    "w": 80,
    "h": 24
  },
  {
    "id": "in_lib_kit_0",
    "x": 1848,
    "y": 220,
    "w": 24,
    "h": 20
  },
  {
    "id": "in_lib_kit_end",
    "x": 1848,
    "y": 380,
    "w": 24,
    "h": 20
  },
  {
    "id": "in_din_lou_0",
    "x": 1648,
    "y": 620,
    "w": 24,
    "h": 180
  },
  {
    "id": "in_din_lou_end",
    "x": 1648,
    "y": 940,
    "w": 24,
    "h": 160
  },
  {
    "id": "in_din_gar_0",
    "x": 1080,
    "y": 1188,
    "w": 70,
    "h": 24
  },
  {
    "id": "in_din_gar_end",
    "x": 1290,
    "y": 1188,
    "w": 70,
    "h": 24
  },
  {
    "id": "in_din_cel_0",
    "x": 1360,
    "y": 1188,
    "w": 80,
    "h": 24
  },
  {
    "id": "in_din_cel_end",
    "x": 1580,
    "y": 1188,
    "w": 80,
    "h": 24
  },
  {
    "id": "in_kit_lou_0",
    "x": 1860,
    "y": 528,
    "w": 30,
    "h": 24
  },
  {
    "id": "in_kit_lou_end",
    "x": 2030,
    "y": 528,
    "w": 30,
    "h": 24
  },
  {
    "id": "in_kit_con_0",
    "x": 2060,
    "y": 528,
    "w": 120,
    "h": 24
  },
  {
    "id": "in_kit_con_end",
    "x": 2320,
    "y": 528,
    "w": 120,
    "h": 24
  },
  {
    "id": "in_lou_con_0_top",
    "x": 2048,
    "y": 540,
    "w": 24,
    "h": 24
  },
  {
    "id": "win_lou_con",
    "x": 2048,
    "y": 564,
    "w": 24,
    "h": 122,
    "transparent": true,
    "vertical": true,
    "label": "花房玻璃长窗"
  },
  {
    "id": "in_lou_con_0_bot",
    "x": 2048,
    "y": 686,
    "w": 24,
    "h": 24
  },
  {
    "id": "in_lou_con_end",
    "x": 2048,
    "y": 850,
    "w": 24,
    "h": 170
  },
  {
    "id": "in_lou_cha_seal_end",
    "x": 2048,
    "y": 1020,
    "w": 24,
    "h": 80
  },
  {
    "id": "in_lou_cel_0",
    "x": 1660,
    "y": 1088,
    "w": 50,
    "h": 24
  },
  {
    "id": "in_lou_cel_end",
    "x": 1850,
    "y": 1088,
    "w": 50,
    "h": 24
  },
  {
    "id": "in_con_cha_0_left",
    "x": 2060,
    "y": 1008,
    "w": 28,
    "h": 24
  },
  {
    "id": "win_con_cha",
    "x": 2088,
    "y": 1008,
    "w": 114,
    "h": 24,
    "transparent": true,
    "vertical": false,
    "label": "花房礼拜堂花窗"
  },
  {
    "id": "in_con_cha_0_right",
    "x": 2202,
    "y": 1008,
    "w": 28,
    "h": 24
  },
  {
    "id": "in_con_cha_end",
    "x": 2370,
    "y": 1008,
    "w": 170,
    "h": 24
  },
  {
    "id": "in_gar_cel_0",
    "x": 1348,
    "y": 1320,
    "w": 24,
    "h": 140
  },
  {
    "id": "in_gar_cel_end",
    "x": 1348,
    "y": 1600,
    "w": 24,
    "h": 140
  },
  {
    "id": "in_cel_ele_0",
    "x": 1888,
    "y": 1480,
    "w": 24,
    "h": 60
  },
  {
    "id": "in_cel_ele_end",
    "x": 1888,
    "y": 1680,
    "w": 24,
    "h": 60
  },
  {
    "id": "in_cha_ele_0",
    "x": 2060,
    "y": 1468,
    "w": 110,
    "h": 24
  },
  {
    "id": "in_cha_ele_end",
    "x": 2310,
    "y": 1468,
    "w": 110,
    "h": 24
  },
  {
    "id": "in_stu_gar_0",
    "x": 528,
    "y": 1320,
    "w": 24,
    "h": 40
  },
  {
    "id": "in_stu_gar_end",
    "x": 528,
    "y": 1500,
    "w": 24,
    "h": 40
  },
  {
    "id": "obs_pillar",
    "x": 200,
    "y": 250,
    "w": 140,
    "h": 42
  },
  {
    "id": "lib_shelf",
    "x": 1080,
    "y": 190,
    "w": 240,
    "h": 38
  },
  {
    "id": "kit_island",
    "x": 2040,
    "y": 260,
    "w": 190,
    "h": 46
  },
  {
    "id": "gal_wall",
    "x": 670,
    "y": 640,
    "w": 60,
    "h": 130
  },
  {
    "id": "lounge_sofa",
    "x": 1760,
    "y": 740,
    "w": 140,
    "h": 44
  },
  {
    "id": "study_desk",
    "x": 180,
    "y": 1210,
    "w": 170,
    "h": 46
  },
  {
    "id": "cellar_barrels",
    "x": 1560,
    "y": 1450,
    "w": 170,
    "h": 48
  }
];

// Central Dining Hall round table
export const ROUND_TABLE = {
  "x": 1290,
  "y": 910,
  "radius": 108
};
export const BELL_POINT = { x: 1290, y: 910, interactRadius: 155 };

// 18 spread-out manor tasks across ALL 12 rooms
export const TASKS = [
  {
    "id": "t_obs_1",
    "roomId": "observatory",
    "roomName": "星空观象台",
    "label": "校准星象望远镜",
    "minigame": "wires",
    "x": 165,
    "y": 185,
    "icon": "🔭"
  },
  {
    "id": "t_obs_2",
    "roomId": "observatory",
    "roomName": "星空观象台",
    "label": "记录星轨星图",
    "minigame": "books",
    "x": 435,
    "y": 185,
    "icon": "✨"
  },
  {
    "id": "t_lib_1",
    "roomId": "library",
    "roomName": "古典图书馆",
    "label": "按序整理典籍",
    "minigame": "books",
    "x": 1190,
    "y": 115,
    "icon": "📚"
  },
  {
    "id": "t_lib_2",
    "roomId": "library",
    "roomName": "古典图书馆",
    "label": "盖章归档秘录",
    "minigame": "books",
    "x": 1530,
    "y": 380,
    "icon": "📜"
  },
  {
    "id": "t_kit_1",
    "roomId": "kitchen",
    "roomName": "庄园厨房",
    "label": "猛火熬制浓汤",
    "minigame": "stove",
    "x": 2140,
    "y": 160,
    "icon": "🍲"
  },
  {
    "id": "t_kit_2",
    "roomId": "kitchen",
    "roomName": "庄园厨房",
    "label": "擦洗银质茶具",
    "minigame": "potion",
    "x": 2350,
    "y": 210,
    "icon": "🫖"
  },
  {
    "id": "t_con_1",
    "roomId": "conservatory",
    "roomName": "玻璃花房",
    "label": "浇灌月光兰花",
    "minigame": "potion",
    "x": 2445,
    "y": 640,
    "icon": "🌺"
  },
  {
    "id": "t_con_2",
    "roomId": "conservatory",
    "roomName": "玻璃花房",
    "label": "修剪玻璃藤蔓",
    "minigame": "wires",
    "x": 2445,
    "y": 910,
    "icon": "🌿"
  },
  {
    "id": "t_gal_1",
    "roomId": "gallery",
    "roomName": "肖像画廊",
    "label": "修复古典油画",
    "minigame": "books",
    "x": 790,
    "y": 640,
    "icon": "🖼️"
  },
  {
    "id": "t_din_1",
    "roomId": "dining",
    "roomName": "红毯宴会厅",
    "label": "校准宴会金烛",
    "minigame": "wires",
    "x": 1040,
    "y": 710,
    "icon": "🕯️"
  },
  {
    "id": "t_lou_1",
    "roomId": "lounge",
    "roomName": "雪茄会客厅",
    "label": "调试复古留声机",
    "minigame": "wires",
    "x": 1740,
    "y": 625,
    "icon": "📻"
  },
  {
    "id": "t_cha_1",
    "roomId": "chapel",
    "roomName": "古堡礼拜堂",
    "label": "擦拭彩绘花窗",
    "minigame": "potion",
    "x": 2445,
    "y": 1130,
    "icon": "⛪"
  },
  {
    "id": "t_cha_2",
    "roomId": "chapel",
    "roomName": "古堡礼拜堂",
    "label": "调音管风琴键",
    "minigame": "books",
    "x": 2445,
    "y": 1370,
    "icon": "🎹"
  },
  {
    "id": "t_stu_1",
    "roomId": "study",
    "roomName": "壁炉书房",
    "label": "接通壁炉电路",
    "minigame": "wires",
    "x": 165,
    "y": 1440,
    "icon": "🔥"
  },
  {
    "id": "t_gar_1",
    "roomId": "garden",
    "roomName": "月光后花园",
    "label": "净化喷泉泉水",
    "minigame": "potion",
    "x": 960,
    "y": 1680,
    "icon": "⛲"
  },
  {
    "id": "t_gar_2",
    "roomId": "garden",
    "roomName": "月光后花园",
    "label": "点亮花径路灯",
    "minigame": "wires",
    "x": 710,
    "y": 1690,
    "icon": "🏮"
  },
  {
    "id": "t_cel_1",
    "roomId": "cellar",
    "roomName": "幽暗地窖",
    "label": "调配古堡红酒",
    "minigame": "potion",
    "x": 1790,
    "y": 1640,
    "icon": "🍷"
  },
  {
    "id": "t_ele_1",
    "roomId": "electric",
    "roomName": "配电室",
    "label": "平衡备用电容",
    "minigame": "wires",
    "x": 2030,
    "y": 1730,
    "icon": "🔋"
  },
  {
    "id": "t_tea_1",
    "roomId": "tea_room",
    "roomName": "古董茶室",
    "label": "冲泡英式红茶",
    "minigame": "potion",
    "x": 165,
    "y": 650,
    "icon": "🫖"
  },
  {
    "id": "t_tea_2",
    "roomId": "tea_room",
    "roomName": "古董茶室",
    "label": "核对宾客名录",
    "minigame": "books",
    "x": 165,
    "y": 830,
    "icon": "📖"
  }
];

// Sabotage repair box in Electrical room
export const POWER_BOX = {
  "x": 2320,
  "y": 1710,
  "roomName": "配电室",
  "radius": 90
};

// Dual-valve Fire / Toxic Mist Crisis repair points (West Study + East Kitchen)
export const CRISIS_VALVES = [
  {
    "id": "valve_west",
    "roomId": "study",
    "roomName": "壁炉书房",
    "label": "西翼消防阀",
    "x": 165,
    "y": 1020,
    "radius": 95
  },
  {
    "id": "valve_east",
    "roomId": "kitchen",
    "roomName": "庄园厨房",
    "label": "东翼消防阀",
    "x": 2350,
    "y": 310,
    "radius": 95
  }
];

// Retro CCTV Security Console in Study
export const SECURITY_DESK = {
  "x": 420,
  "y": 1020,
  "roomName": "壁炉书房",
  "radius": 95
};

// 4 live manor CCTV cameras watching key junctions & bridges
export const CCTV_CAMERAS = [
  {
    "id": "cam_gallery",
    "name": "西翼肖像长廊",
    "x": 700,
    "y": 890,
    "radius": 340
  },
  {
    "id": "cam_north",
    "name": "北塔回廊桥",
    "x": 1660,
    "y": 310,
    "radius": 340
  },
  {
    "id": "cam_lounge",
    "name": "东翼会客厅口",
    "x": 1860,
    "y": 870,
    "radius": 340
  },
  {
    "id": "cam_south",
    "name": "花园地窖交口",
    "x": 1360,
    "y": 1530,
    "radius": 340
  }
];

// 6 heavy manor doors Ducks can slam shut for 8s
export const DOORS = [
  {
    "id": "door_lib",
    "roomId": "library",
    "name": "图书馆拱门",
    "x": 1220,
    "y": 448,
    "w": 140,
    "h": 24,
    "vertical": false
  },
  {
    "id": "door_gal",
    "roomId": "gallery",
    "name": "西画廊正门",
    "x": 848,
    "y": 820,
    "w": 24,
    "h": 140,
    "vertical": true
  },
  {
    "id": "door_lou",
    "roomId": "lounge",
    "name": "会客厅正门",
    "x": 1648,
    "y": 800,
    "w": 24,
    "h": 140,
    "vertical": true
  },
  {
    "id": "door_gar",
    "roomId": "garden",
    "name": "后花园拱门",
    "x": 1150,
    "y": 1188,
    "w": 140,
    "h": 24,
    "vertical": false
  },
  {
    "id": "door_kit",
    "roomId": "kitchen",
    "name": "厨房回廊门",
    "x": 1848,
    "y": 240,
    "w": 24,
    "h": 140,
    "vertical": true
  },
  {
    "id": "door_ele",
    "roomId": "electric",
    "roomName": "配电室",
    "name": "配电室铁闸",
    "x": 2170,
    "y": 1468,
    "w": 140,
    "h": 24,
    "vertical": false
  },
  {
    "id": "door_tea_n",
    "roomId": "tea_room",
    "roomName": "古董茶室",
    "name": "茶室北门",
    "x": 240,
    "y": 548,
    "w": 140,
    "h": 24,
    "vertical": false
  },
  {
    "id": "door_tea_e",
    "roomId": "tea_room",
    "roomName": "古董茶室",
    "name": "茶室东门",
    "x": 528,
    "y": 660,
    "w": 24,
    "h": 140,
    "vertical": true
  },
  {
    "id": "door_cel",
    "roomId": "cellar",
    "roomName": "幽暗地窖",
    "name": "地窖石门",
    "x": 1440,
    "y": 1188,
    "w": 140,
    "h": 24,
    "vertical": false
  }
];

// Warm flickering candelabra placements across the castle
export const CANDLES = [
  {
    "x": 975,
    "y": 675
  },
  {
    "x": 1605,
    "y": 675
  },
  {
    "x": 975,
    "y": 1145
  },
  {
    "x": 1605,
    "y": 1145
  },
  {
    "x": 135,
    "y": 160
  },
  {
    "x": 920,
    "y": 105
  },
  {
    "x": 1915,
    "y": 145
  },
  {
    "x": 2120,
    "y": 600
  },
  {
    "x": 2120,
    "y": 1085
  },
  {
    "x": 115,
    "y": 1475
  },
  {
    "x": 1420,
    "y": 1260
  },
  {
    "x": 2365,
    "y": 1545
  },
  {
    "x": 135,
    "y": 605
  },
  {
    "x": 485,
    "y": 875
  }
];

// 6 secret vents arranged in 2 three-way loops (West Wing loop & East Wing loop!)
export const VENTS = [
  {
    "id": "v_obs",
    "roomName": "星空观象台",
    "x": 165,
    "y": 470,
    "to": "v_stu"
  },
  {
    "id": "v_stu",
    "roomName": "壁炉书房",
    "x": 150,
    "y": 1020,
    "to": "v_gar"
  },
  {
    "id": "v_gar",
    "roomName": "月光后花园",
    "x": 630,
    "y": 1710,
    "to": "v_obs"
  },
  {
    "id": "v_kit",
    "roomName": "庄园厨房",
    "x": 2350,
    "y": 420,
    "to": "v_cha"
  },
  {
    "id": "v_cha",
    "roomName": "古堡礼拜堂",
    "x": 2445,
    "y": 1250,
    "to": "v_cel"
  },
  {
    "id": "v_cel",
    "roomName": "幽暗地窖",
    "x": 1450,
    "y": 1650,
    "to": "v_kit"
  }
];

// Transparent Gothic glass partition windows: block movement & melee reach, allow sightlines!
export const WINDOWS = WALLS.filter((w) => w.transparent);

// Spawn ring around the grand Dining Hall round table (up to 8 players, spaciously seated around table)
export const TABLE_SPAWNS = Array.from({ length: 8 }, (_, i) => {
  const ang = (i / 8) * Math.PI * 2 - Math.PI / 2;
  return {
    x: Math.round(ROUND_TABLE.x + Math.cos(ang) * 196),
    y: Math.round(ROUND_TABLE.y + Math.sin(ang) * 196)
  };
});

// 100% obstacle-free waypoint graph across all 12 winged rooms & 19 doorways/arches
export const WAYPOINTS = [
  {
    "id": "d_obs_gal",
    "x": 540,
    "y": 440,
    "neighbors": [
      "obs_e",
      "gal_nw"
    ]
  },
  {
    "id": "d_gal_lib",
    "x": 860,
    "y": 390,
    "neighbors": [
      "gal_ne",
      "lib_w"
    ]
  },
  {
    "id": "d_gal_din",
    "x": 860,
    "y": 890,
    "neighbors": [
      "gal_e",
      "din_w"
    ]
  },
  {
    "id": "d_gal_stu",
    "x": 540,
    "y": 1110,
    "neighbors": [
      "gal_sw",
      "stu_e"
    ]
  },
  {
    "id": "d_gal_gar",
    "x": 700,
    "y": 1320,
    "neighbors": [
      "gal_s",
      "gar_nw"
    ]
  },
  {
    "id": "d_stu_gar",
    "x": 540,
    "y": 1430,
    "neighbors": [
      "stu_se",
      "gar_w"
    ]
  },
  {
    "id": "d_lib_din",
    "x": 1290,
    "y": 460,
    "neighbors": [
      "lib_s",
      "din_foyer"
    ]
  },
  {
    "id": "d_lib_kit",
    "x": 1860,
    "y": 310,
    "neighbors": [
      "lib_bridge",
      "kit_w"
    ]
  },
  {
    "id": "d_din_lou",
    "x": 1660,
    "y": 870,
    "neighbors": [
      "din_e",
      "lou_w"
    ]
  },
  {
    "id": "d_din_gar",
    "x": 1220,
    "y": 1200,
    "neighbors": [
      "din_sw",
      "gar_arch"
    ]
  },
  {
    "id": "d_din_cel",
    "x": 1510,
    "y": 1200,
    "neighbors": [
      "din_se",
      "cel_nw"
    ]
  },
  {
    "id": "d_kit_lou",
    "x": 1960,
    "y": 540,
    "neighbors": [
      "kit_s",
      "lou_ne"
    ]
  },
  {
    "id": "d_kit_con",
    "x": 2250,
    "y": 540,
    "neighbors": [
      "kit_se",
      "con_n"
    ]
  },
  {
    "id": "d_lou_con",
    "x": 2060,
    "y": 780,
    "neighbors": [
      "lou_e",
      "con_w"
    ]
  },
  {
    "id": "d_lou_cel",
    "x": 1780,
    "y": 1100,
    "neighbors": [
      "lou_s",
      "cel_neck"
    ]
  },
  {
    "id": "d_con_cha",
    "x": 2300,
    "y": 1020,
    "neighbors": [
      "con_s",
      "cha_n"
    ]
  },
  {
    "id": "d_gar_cel",
    "x": 1360,
    "y": 1530,
    "neighbors": [
      "gar_e",
      "cel_w"
    ]
  },
  {
    "id": "d_cel_ele",
    "x": 1900,
    "y": 1610,
    "neighbors": [
      "cel_se",
      "ele_w"
    ]
  },
  {
    "id": "d_cha_ele",
    "x": 2240,
    "y": 1480,
    "neighbors": [
      "cha_s",
      "ele_n"
    ]
  },
  {
    "id": "obs_nw",
    "x": 165,
    "y": 185,
    "neighbors": [
      "obs_ne",
      "obs_sw"
    ]
  },
  {
    "id": "obs_ne",
    "x": 430,
    "y": 185,
    "neighbors": [
      "obs_nw",
      "obs_e"
    ]
  },
  {
    "id": "obs_e",
    "x": 430,
    "y": 440,
    "neighbors": [
      "obs_ne",
      "d_obs_gal",
      "obs_s",
      "obs_sw"
    ]
  },
  {
    "id": "obs_s",
    "x": 310,
    "y": 440,
    "neighbors": [
      "obs_e",
      "obs_sw",
      "d_obs_tea"
    ]
  },
  {
    "id": "obs_sw",
    "x": 165,
    "y": 440,
    "neighbors": [
      "obs_nw",
      "obs_s",
      "obs_e"
    ]
  },
  {
    "id": "lib_w",
    "x": 970,
    "y": 350,
    "neighbors": [
      "d_gal_lib",
      "lib_nw",
      "lib_s"
    ]
  },
  {
    "id": "lib_nw",
    "x": 970,
    "y": 120,
    "neighbors": [
      "lib_w",
      "lib_n"
    ]
  },
  {
    "id": "lib_n",
    "x": 1290,
    "y": 120,
    "neighbors": [
      "lib_nw",
      "lib_ne"
    ]
  },
  {
    "id": "lib_ne",
    "x": 1530,
    "y": 120,
    "neighbors": [
      "lib_n",
      "lib_e"
    ]
  },
  {
    "id": "lib_s",
    "x": 1290,
    "y": 350,
    "neighbors": [
      "lib_w",
      "d_lib_din",
      "lib_e"
    ]
  },
  {
    "id": "lib_e",
    "x": 1530,
    "y": 310,
    "neighbors": [
      "lib_ne",
      "lib_s",
      "lib_bridge"
    ]
  },
  {
    "id": "lib_bridge",
    "x": 1740,
    "y": 310,
    "neighbors": [
      "lib_e",
      "d_lib_kit"
    ]
  },
  {
    "id": "kit_w",
    "x": 1960,
    "y": 310,
    "neighbors": [
      "d_lib_kit",
      "kit_nw",
      "kit_s"
    ]
  },
  {
    "id": "kit_nw",
    "x": 1960,
    "y": 165,
    "neighbors": [
      "kit_w",
      "kit_ne"
    ]
  },
  {
    "id": "kit_ne",
    "x": 2340,
    "y": 165,
    "neighbors": [
      "kit_nw",
      "kit_e"
    ]
  },
  {
    "id": "kit_e",
    "x": 2340,
    "y": 420,
    "neighbors": [
      "kit_ne",
      "kit_se"
    ]
  },
  {
    "id": "kit_s",
    "x": 1960,
    "y": 430,
    "neighbors": [
      "kit_w",
      "d_kit_lou",
      "kit_se"
    ]
  },
  {
    "id": "kit_se",
    "x": 2250,
    "y": 430,
    "neighbors": [
      "kit_s",
      "kit_e",
      "d_kit_con"
    ]
  },
  {
    "id": "con_n",
    "x": 2250,
    "y": 640,
    "neighbors": [
      "d_kit_con",
      "con_c"
    ]
  },
  {
    "id": "con_w",
    "x": 2160,
    "y": 780,
    "neighbors": [
      "d_lou_con",
      "con_c"
    ]
  },
  {
    "id": "con_c",
    "x": 2300,
    "y": 780,
    "neighbors": [
      "con_n",
      "con_w",
      "con_s"
    ]
  },
  {
    "id": "con_s",
    "x": 2300,
    "y": 920,
    "neighbors": [
      "con_c",
      "d_con_cha"
    ]
  },
  {
    "id": "gal_nw",
    "x": 615,
    "y": 440,
    "neighbors": [
      "d_obs_gal",
      "gal_ne",
      "gal_wl"
    ]
  },
  {
    "id": "gal_ne",
    "x": 790,
    "y": 440,
    "neighbors": [
      "gal_nw",
      "d_gal_lib",
      "gal_wr"
    ]
  },
  {
    "id": "gal_wl",
    "x": 615,
    "y": 710,
    "neighbors": [
      "gal_nw",
      "gal_midl",
      "d_tea_gal"
    ]
  },
  {
    "id": "gal_wr",
    "x": 790,
    "y": 710,
    "neighbors": [
      "gal_ne",
      "gal_e"
    ]
  },
  {
    "id": "gal_midl",
    "x": 615,
    "y": 890,
    "neighbors": [
      "gal_wl",
      "gal_e",
      "gal_sw"
    ]
  },
  {
    "id": "gal_e",
    "x": 790,
    "y": 890,
    "neighbors": [
      "gal_wr",
      "gal_midl",
      "d_gal_din",
      "gal_se"
    ]
  },
  {
    "id": "gal_sw",
    "x": 615,
    "y": 1110,
    "neighbors": [
      "gal_midl",
      "d_gal_stu",
      "gal_s"
    ]
  },
  {
    "id": "gal_se",
    "x": 790,
    "y": 1110,
    "neighbors": [
      "gal_e",
      "gal_s"
    ]
  },
  {
    "id": "gal_s",
    "x": 700,
    "y": 1230,
    "neighbors": [
      "gal_sw",
      "gal_se",
      "d_gal_gar"
    ]
  },
  {
    "id": "din_foyer",
    "x": 1290,
    "y": 560,
    "neighbors": [
      "d_lib_din",
      "din_n"
    ]
  },
  {
    "id": "din_n",
    "x": 1290,
    "y": 710,
    "neighbors": [
      "din_foyer",
      "din_nw",
      "din_ne"
    ]
  },
  {
    "id": "din_nw",
    "x": 1040,
    "y": 710,
    "neighbors": [
      "din_n",
      "din_w"
    ]
  },
  {
    "id": "din_ne",
    "x": 1540,
    "y": 710,
    "neighbors": [
      "din_n",
      "din_e"
    ]
  },
  {
    "id": "din_w",
    "x": 1010,
    "y": 890,
    "neighbors": [
      "d_gal_din",
      "din_nw",
      "din_sw"
    ]
  },
  {
    "id": "din_e",
    "x": 1560,
    "y": 890,
    "neighbors": [
      "d_din_lou",
      "din_ne",
      "din_se"
    ]
  },
  {
    "id": "din_sw",
    "x": 1140,
    "y": 1110,
    "neighbors": [
      "din_w",
      "din_se",
      "d_din_gar"
    ]
  },
  {
    "id": "din_se",
    "x": 1510,
    "y": 1110,
    "neighbors": [
      "din_e",
      "din_sw",
      "d_din_cel"
    ]
  },
  {
    "id": "lou_nw",
    "x": 1720,
    "y": 640,
    "neighbors": [
      "lou_ne",
      "lou_w"
    ]
  },
  {
    "id": "lou_ne",
    "x": 1960,
    "y": 640,
    "neighbors": [
      "d_kit_lou",
      "lou_nw",
      "lou_e"
    ]
  },
  {
    "id": "lou_w",
    "x": 1720,
    "y": 870,
    "neighbors": [
      "d_din_lou",
      "lou_nw",
      "lou_s"
    ]
  },
  {
    "id": "lou_e",
    "x": 1960,
    "y": 830,
    "neighbors": [
      "lou_ne",
      "d_lou_con",
      "lou_se"
    ]
  },
  {
    "id": "lou_s",
    "x": 1780,
    "y": 1000,
    "neighbors": [
      "lou_w",
      "lou_se",
      "d_lou_cel"
    ]
  },
  {
    "id": "lou_se",
    "x": 1960,
    "y": 1000,
    "neighbors": [
      "lou_e",
      "lou_s"
    ]
  },
  {
    "id": "cha_n",
    "x": 2300,
    "y": 1120,
    "neighbors": [
      "d_con_cha",
      "cha_c"
    ]
  },
  {
    "id": "cha_c",
    "x": 2300,
    "y": 1250,
    "neighbors": [
      "cha_n",
      "cha_e",
      "cha_s"
    ]
  },
  {
    "id": "cha_e",
    "x": 2440,
    "y": 1250,
    "neighbors": [
      "cha_c"
    ]
  },
  {
    "id": "cha_s",
    "x": 2240,
    "y": 1390,
    "neighbors": [
      "cha_c",
      "d_cha_ele"
    ]
  },
  {
    "id": "stu_nw",
    "x": 150,
    "y": 1040,
    "neighbors": [
      "stu_n",
      "stu_ne",
      "stu_w"
    ]
  },
  {
    "id": "stu_n",
    "x": 310,
    "y": 1040,
    "neighbors": [
      "stu_nw",
      "stu_ne",
      "d_tea_stu"
    ]
  },
  {
    "id": "stu_ne",
    "x": 430,
    "y": 1040,
    "neighbors": [
      "stu_n",
      "stu_nw",
      "stu_e"
    ]
  },
  {
    "id": "stu_w",
    "x": 125,
    "y": 1230,
    "neighbors": [
      "stu_nw",
      "stu_sw"
    ]
  },
  {
    "id": "stu_e",
    "x": 430,
    "y": 1110,
    "neighbors": [
      "stu_ne",
      "d_gal_stu",
      "stu_se"
    ]
  },
  {
    "id": "stu_sw",
    "x": 165,
    "y": 1430,
    "neighbors": [
      "stu_w",
      "stu_se"
    ]
  },
  {
    "id": "stu_se",
    "x": 430,
    "y": 1430,
    "neighbors": [
      "stu_e",
      "stu_sw",
      "d_stu_gar"
    ]
  },
  {
    "id": "gar_arch",
    "x": 1220,
    "y": 1290,
    "neighbors": [
      "d_din_gar",
      "gar_ne"
    ]
  },
  {
    "id": "gar_nw",
    "x": 700,
    "y": 1430,
    "neighbors": [
      "d_gal_gar",
      "gar_w",
      "gar_ne",
      "gar_sw"
    ]
  },
  {
    "id": "gar_w",
    "x": 630,
    "y": 1430,
    "neighbors": [
      "d_stu_gar",
      "gar_nw",
      "gar_sw"
    ]
  },
  {
    "id": "gar_ne",
    "x": 1220,
    "y": 1430,
    "neighbors": [
      "gar_arch",
      "gar_nw",
      "gar_e",
      "gar_se"
    ]
  },
  {
    "id": "gar_e",
    "x": 1260,
    "y": 1530,
    "neighbors": [
      "gar_ne",
      "d_gar_cel",
      "gar_se"
    ]
  },
  {
    "id": "gar_sw",
    "x": 700,
    "y": 1680,
    "neighbors": [
      "gar_nw",
      "gar_w",
      "gar_se"
    ]
  },
  {
    "id": "gar_se",
    "x": 1120,
    "y": 1680,
    "neighbors": [
      "gar_sw",
      "gar_ne",
      "gar_e"
    ]
  },
  {
    "id": "cel_neck",
    "x": 1780,
    "y": 1180,
    "neighbors": [
      "d_lou_cel",
      "cel_ne"
    ]
  },
  {
    "id": "cel_nw",
    "x": 1510,
    "y": 1320,
    "neighbors": [
      "d_din_cel",
      "cel_ne",
      "cel_w"
    ]
  },
  {
    "id": "cel_ne",
    "x": 1790,
    "y": 1320,
    "neighbors": [
      "cel_neck",
      "cel_nw",
      "cel_se"
    ]
  },
  {
    "id": "cel_w",
    "x": 1450,
    "y": 1530,
    "neighbors": [
      "d_gar_cel",
      "cel_nw",
      "cel_sw"
    ]
  },
  {
    "id": "cel_sw",
    "x": 1450,
    "y": 1640,
    "neighbors": [
      "cel_w",
      "cel_se"
    ]
  },
  {
    "id": "cel_se",
    "x": 1790,
    "y": 1610,
    "neighbors": [
      "cel_ne",
      "cel_sw",
      "d_cel_ele"
    ]
  },
  {
    "id": "ele_w",
    "x": 2020,
    "y": 1610,
    "neighbors": [
      "d_cel_ele",
      "ele_n",
      "ele_e"
    ]
  },
  {
    "id": "ele_n",
    "x": 2240,
    "y": 1580,
    "neighbors": [
      "d_cha_ele",
      "ele_w",
      "ele_e"
    ]
  },
  {
    "id": "ele_e",
    "x": 2280,
    "y": 1700,
    "neighbors": [
      "ele_w",
      "ele_n"
    ]
  },
  {
    "id": "d_obs_tea",
    "x": 310,
    "y": 560,
    "neighbors": [
      "obs_s",
      "tea_c"
    ]
  },
  {
    "id": "d_tea_gal",
    "x": 540,
    "y": 730,
    "neighbors": [
      "tea_c",
      "gal_wl"
    ]
  },
  {
    "id": "d_tea_stu",
    "x": 310,
    "y": 920,
    "neighbors": [
      "tea_c",
      "stu_n"
    ]
  },
  {
    "id": "tea_c",
    "x": 310,
    "y": 730,
    "neighbors": [
      "d_obs_tea",
      "d_tea_gal",
      "d_tea_stu",
      "tea_w"
    ]
  },
  {
    "id": "tea_w",
    "x": 180,
    "y": 730,
    "neighbors": [
      "tea_c"
    ]
  }
];

export function getRoomAt(x, y) {
  for (const r of ROOMS) {
    const boxes = r.zones || [r];
    for (const z of boxes) {
      if (x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h) return r;
    }
  }
  return ROOMS[5]; // default Dining Hall
}
