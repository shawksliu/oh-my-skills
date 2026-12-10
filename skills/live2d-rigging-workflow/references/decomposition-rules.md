# Live2D 拆解图行业设计规范与通用提示词骨架

> 核心经验：拆解图的质量决定了后续 80% 的动画上限。与其在切分与代码阶段疲于擦补穿帮，不如在生成阶段把 Live2D 行业结构约束一次性写死。

---

## 一、拆解图制作的 6 条行业核心法则

### 法则 1：两步法锁透视，一次性出全表锁比例
- **禁止**凭空分批生成零散部件（极易出现“正面透视配饰硬套 3/4 侧面主体”、各部件线宽和相对尺度严重漂移）。
- **标准路径**：
  1. **Step 1（完整基准图）**：生成一张纯透明底、包含完整角色与交互道具的成图，锁死视角（如 3/4 侧面）、整体比例、遮挡关系、配饰贴合弧度与近远侧肢体明暗。
  2. **Step 2（全量分区拆件表）**：在同一会话上下文中，严格参照 Step 1 基准图，将全套可动件按行分区一次性排布在单张高分辨率画布（如 16:9）上输出。
  3. **Step 3（按需单件补生）**：若全量表中仅 1~2 个部件存在手性或透视瑕疵，在同一会话中针对该单件补生替换，勿推倒重来。

### 法则 2：原生透明通道与镂空孔洞约束
- **严禁要求绿幕/实色底**：只要生图工具支持透明底 PNG，绝不退回绿幕方案——色键抠图极易在细睫毛、浅色发丝/羽绒、半透明腮红边缘留下溢色残边。
- **反假透明声明**：必须显式排除纯色/渐变背景、手绘灰白棋盘格、地面投影、文字编号、边框线与辅助箭头。
- **封闭空洞真透明**：凡含镂空结构（轮辐间隙、编织网孔、机械框架、蕾丝、把手环孔），必须显式强调空隙内部 `100% HOLLOW TRANSPARENT`。

### 法则 3：主体层零残影 & 单源独占（Zero Ghost & Zero Duplicate）
- **被覆盖基底必须“光秃干净”**：
  - 躯干基底必须 100% 光滑完整，严禁残留画死的收拢手臂/翅膀、尾巴、围巾或腿根——否则子部件一动立刻露出静态重影；
  - 脸部基底必须把眼部、口部、可动腮红、刘海区域留白平滑，不画死五官。
- **每个可动元素只能存在于唯一图层**：
  - 虹膜层只画纯渐变色环，**严禁**自带黑瞳孔与白高光点（瞳孔和高光已是独立层）；
  - 容器型道具框架（主车架、武器主体、握把主杆）必须写死排他列表（`WITHOUT ... / ZERO ... attached`），避免把已单独拆出的可动拉杆、挂件、按钮又画在主杆上；
  - 口腔/下颌结构避免“完整下颌缘 + 带边缘下颌袋”双重叠加导致张嘴出现“双嘴”。

### 法则 4：0° 规范直骨 + 等径匹配 + 胶囊圆帽（Canonical Rigging Geometry）
这是决定 2-Bone IK 与多段旋转能否零接缝的关键几何规范：
1. **素材态 0° 笔直**：所有旋转肢体骨段、连杆、曲柄必须 100% 竖直或 100% 水平，**严禁预先画成弯曲姿态**（预弯曲的骨头接入 IK 旋转必然变形错位）。
2. **相邻段等径匹配**：串联的关节段（如上臂→前臂→腕口、大腿→小腿→脚踝）在连接口处的**管径/宽度必须完全一致**，避免粗细突变。
3. **光滑半球形胶囊帽（Rounded Capsule Cap）**：
   - 严禁**一刀平切**（旋转关节时必然裂出三角形缺口或背景镂空）；
   - 严禁**夸张大骨球**或**内部封闭深色圆圈线**（旋转时出现违和“双球头”与明显黑圆接缝）；
   - 正确形态：所有旋转端头以平滑半圆弧自然收口，内部无封闭切线，颈底与躯干颈口均预留饱满凸弧重叠余量。
4. **多段拆分边界清晰**：3 段式肢体必须明确区分「肩→肘圆帽」「肘圆帽→腕圆帽」「仅手部+极短腕套」，防止第 1/2 段被画成完整尖端、第 3 段又自带一整截前臂导致无法拼接。

### 法则 5：近/远侧与手性（Chirality）透视分离
- 在 3/4 侧面或立体视角下，**严禁**只画一侧肢体/对称道具再靠镜像复用给另一侧：
  - **手性方向**：前景近侧手/臂与背景远侧手/臂的朝向相反（例如近侧常为手背朝外 Dorsal 扣握，远侧常为掌侧/内侧扶握），复用必然导致“反手”；
  - **透视与纵深明暗**：近侧与远侧的对称足部、对称连杆、对称踏板/握件在 3/4 视角下轴杆朝向相反，且远侧应自带柔和的纵深暗部着色以增强 2.5D 立体层次。

### 法则 6：尺度均衡、宽间距与机械接口完整
- **小部件禁止缩水**：眼部组件（眼睑、睫毛、高光）、小型机械件（踏板、拉杆、铃铛/挂饰）在全量表中容易被模型画得过小糊掉，必须显式要求 `generously sized and crisp` 并分配充足行宽。
- **宽透明间距**：每个独立部件四周留出宽敞透明空白（`WIDE empty transparent space so ZERO parts touch`），便于后续自动连通域切分。
- **机械插接结构齐全**：存在伸缩、旋转、紧固关系的道具件，拆件时必须自带对应接口——如伸缩件底部自带向下延伸的**插管/滑杆**、连杆两端自带**圆轴孔**、旋转件自带**旋入轴杆**、挂件自带完整**安装支架**。

---

## 二、通用精细拆件颗粒度参考表

按动画精细度需求，可将角色与交互道具按 4 行布局规划：

| 分区 | 典型分层模块 | 关键拆分要点 |
| :--- | :--- | :--- |
| **Row 1：头部、微表情与毛发** | 光滑头颈基底、多段口颌+口腔内壁舌头、8 层精细眼部、多层毛发/羽冠、面部点缀 | 眼部拆至：眼白 / 纯渐变虹膜 / 独立瞳孔 / 独立高光 / 上眼睑睫毛 / 下眼睑 / 闭眼笑弧 / 眉；毛发分后脑/中层/前刘海至少 3 层以实现级联物理；口腔内壁独立防张嘴镂空 |
| **Row 2：主体躯干与柔体配饰** | 100% 光滑纯净躯干、胸毛/胸饰、双层尾/裙摆、3/4 贴合式领口配饰 + 上下独立飘带 | 躯干无任何静态肢体/尾部残影，颈口带凸弧顶；领口贴合侧视角不做正面高立领；飘带拆分多条并留根部尖尾重叠余量 |
| **Row 3：远近分离四肢关节** | 近侧上肢（2~3 段）、远侧上肢（2 段）、近侧下肢（大腿/小腿/足）、远侧下肢（大腿/小腿/足） | 全部 0° 笔直、等径胶囊圆帽、明确近侧手背/远侧内侧手性、远侧自带纵深暗部着色 |
| **Row 4：交互道具与机械件** | 镂空旋转件、纯净主框架、独立弹性承托件、独立刚性挂件、独立操纵杆/装饰件、远近对称传动件 | 主框架移除所有可动子件；旋转轮/网状件孔洞 100% 透明；插接件带伸缩杆、轴孔与支架 |

---

## 三、通用两步法英文提示词骨架

> 英文提示词在透明通道约束、解剖方位（`DORSAL` / `NEAR` / `FAR`）与排他项（`ZERO ...`）上的遵循精度显著更稳定。使用时替换 `<...>` 占位符即可。

### 模板 A：Step 1 完整透明底基准图
```text
Generate ONE high-resolution 16:9 studio-grade <ART_STYLE> character illustration of <CHARACTER_DESCRIPTION> interacting with <PROP_DESCRIPTION>, isolated on a TRUE TRANSPARENT BACKGROUND (native RGBA transparent PNG, ONLY the character and prop — NO background, NO ground, NO cast shadow, NO drawn checkerboard, NO text, NO borders).

COMPOSITION & CAMERA (optimized for future Live2D layer rigging):
- Crisp <CAMERA_ANGLE, e.g. 3/4 side profile facing RIGHT>, showing the COMPLETE character and prop from topmost silhouette to lowest contact point, centered with generous empty transparent margins on all four sides.
- Strong front-to-back 3D depth separation (far-side limbs and background parts subtly shaded darker for clear spatial layering).

CHARACTER & ANATOMY:
- Clean, consistent ink line thickness, layered cel shading, clear color separation between adjacent overlapping parts.
- Expressive large eyes with clean multi-layer structure; clear mouth seam suitable for animated open-mouth expressions.
- Multi-tier hair/feathers/appendages clearly grouped into rear, mid, and front clusters.
- Fitted neck/torso accessories wrapping SNUGLY in the exact <CAMERA_ANGLE> perspective (zero sticking-out front-facing collar corners).
- Anatomically accurate chirality: near-side arm/hand viewed from outer <DORSAL/OUTER> perspective, far-side arm/hand reaching behind torso; legs bending naturally with prop cleanly interleaving between near and far limbs.

PROP & MECHANICAL DETAILS:
- Clear mechanical connection points (open mounting tubes, brackets, pivots, grips) and 100% HOLLOW TRANSPARENT spaces inside any spoked, meshed, or hollow structures.
```

### 模板 B：Step 2 一次性全量 4 行拆件表
```text
Based STRICTLY on the complete illustration generated at the start of this chat (preserving 100% identical art style, uniform ink line thickness, color palette, lighting, and <CAMERA_ANGLE> perspective), generate ONE ultra-clean, production-grade 16:9 Live2D RIGGING PARTS SHEET on a TRUE TRANSPARENT BACKGROUND (native RGBA transparent PNG — NO colored/gradient backdrop, NO drawn checkerboard, NO text, NO labels, NO arrows, NO grid lines, NO borders, NO cast shadows).

STRICT LIVE2D JOINT & CONNECTION RULES (MUST FOLLOW EVERY SINGLE RULE):
1. ZERO BAKED-IN GHOST PARTS & ZERO DUPLICATES:
   - The BODY TORSO must be 100% SMOOTH & UNADORNED (COMPLETELY SMOOTH side flank and rump — ABSOLUTELY NO folded limbs, NO tail, NO accessories drawn on it!).
   - The EYE IRIS must be a PURE colored gradient oval ring ONLY (ZERO black pupil center, ZERO white sparkle dots — pupil and highlights are separate parts!).
   - Main prop frames and handles must have ZERO movable sub-parts attached (every movable lever, gadget, cushion, wheel, or strap is drawn separately!).
   - Multi-piece accessories and jaw layers must NOT duplicate overlapping rims or bands!
2. CANONICAL STRAIGHT BONES & MATCHING MATING DIAMETERS:
   - ALL vertical limb bones and vertical crank/rod arms MUST be 100% STRAIGHT VERTICAL (0 degrees, NEVER pre-bent!).
   - ALL horizontal forearm/rod segments and horizontal footrests/pedals MUST be 100% HORIZONTAL (0 degrees).
   - Adjacent mating joint ends MUST have the EXACT SAME tube thickness / width!
3. SMOOTH ROUNDED CAPSULE OVERLAP CAPS (NO FLAT CHOPPED CUTS, NO BULBOUS BONE BALLS):
   - Every movable joint end (torso neck dome, head neck base, knee, ankle, elbow, wrist) MUST terminate in a smooth hemispherical ROUNDED CAPSULE CAP for seamless rotation — NEVER flat chopped edges, NEVER oversized cartoon bone spheres, and NEVER harsh internal closed black circle lines across joints!
4. CONSISTENT SCALE, CHIRALITY & WIDE TRANSPARENT GAPS:
   - Distinguish NEAR (foreground, bright, outer perspective) vs FAR (background, subtle depth shadow, opposite inner perspective) for all symmetric limbs and prop parts.
   - Keep eye components and small mechanical parts generously sized and crisp, never tiny. Leave wide empty transparent margins around EVERY piece so ZERO pieces touch.

ORGANIZE ALL PARTS CLEANLY INTO 4 HORIZONTAL ROWS (left to right):
ROW 1 — HEAD BASE (blank face + rounded neck overlap base), MOUTH/JAW + INNER MOUTH CAVITY, MULTI-TIER HAIR/CREST CLUSTERS, 8-LAYER LARGE EYE PARTS (empty sclera, pure gradient iris, standalone pupil, highlight sparkles, upper lid/lashes, lower lid, closed smile ^ arch, brow), FACIAL ACCENTS (blush/cheek).
ROW 2 — 100% SMOOTH TORSO (rounded neck dome, ZERO limbs/tail), CHEST/TORSO FLUFF, MULTI-LAYER TAIL/DRAPERY, NON-DUPLICATE 3/4 FITTED NECK ACCESSORY & INDEPENDENT RIBBONS/TAILS.
ROW 3 — SEAMLESSLY CONNECTABLE NEAR ARM/LIMB SEGMENTS (upper with rounded elbow cap, straight forearm, compact DORSAL hand with short matching wrist cuff), FAR ARM SEGMENTS, STRAIGHT MATCHING-WIDTH NEAR LEG/FOOT & FAR LEG/FOOT.
ROW 4 — HOLLOW TRANSPARENT ROTATING WHEELS/GEARS, CLEAN MAIN FRAME (open mounting tubes, ZERO attached movable parts), TELESCOPING/MOUNTED SUB-ASSEMBLIES (with downward insertion stem / mounting brackets), CLEAN HANDLE/CONTROLS + SEPARATED LEVERS/GADGETS, PROPERLY SCALED NEAR & FAR DRIVETRAIN/MECHANICAL PARTS (with circular axle holes and spindles).
```

### 模板 C：局部单件补生（精准替换单个缺陷部件）
```text
In the EXACT same art style, ink line weight, lighting, and color palette from the previous images, generate ONE large, crisp isolated Live2D part centered on a TRUE TRANSPARENT BACKGROUND (native RGBA transparent PNG, NO drawn checkerboard, NO solid backdrop, NO surrounding body/prop, NO text, NO shadows):

<PART_NAME & EXACT ORIENTATION / PERSPECTIVE>:
- <EXACT SHAPE, MATING CAP & SCALE REQUIREMENTS>
- <EXPLICIT NEGATIVE CONSTRAINTS: e.g., NO palm facing viewer / NOT a front-facing tall collar / NO attached duplicate parts>
```
