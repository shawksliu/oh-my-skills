---
name: live2d-rigging-workflow
description: Model-agnostic, human-in-the-loop runbook for designing Live2D transparent RGBA decomposition sprite sheets, auditing rigging-readiness before slicing, and building interactive layered WebGL2 Live2D animations with stencil masking, 2-bone IK, spring physics, and close-up visual QA. Use when the user asks to design Live2D parts sheet prompts, audit or slice transparent sprite sheets, build 2.5D layered HTML/WebGL2 Live2D animations, or troubleshoot joint seams, Z-order occlusion, and mechanical/rigging alignment issues.
---

# Live2D 拆解图制作与 2.5D 动画构建通用工作流

本 Skill 面向任意 2.5D 角色（人型、动物、吉祥物）及其交互道具，定义了一套**工具/模型无关、人机协作（Human-in-the-Loop）**的工业级 Live2D 制作与检查规范。

> 按需加载的专项手册（渐进式披露）：
> - 拆解图行业规范与通用提示词骨架：[references/decomposition-rules.md](./references/decomposition-rules.md)
> - 四道质量检查手册与返工决策矩阵：[references/inspection-checklist.md](./references/inspection-checklist.md)
> - 切分、Z 序夹心、骨骼 IK 与物理排坑手册：[references/rigging-pitfalls.md](./references/rigging-pitfalls.md)
> - 透明图校验/连通域切分/网格标定工具：[scripts/rgba_sheet_toolkit.py](./scripts/rgba_sheet_toolkit.py)

---

## 核心协作模式：人机配合（Human-in-the-Loop）

在图像生成环节采用明确分工，不绑定任何特定生图模型或自动化工具：

1. **Agent 负责**：分析角色/道具的运动层次与遮挡关系 → 输出结构化英文提示词 → 接收用户交付的成图 → 执行透明通道与结构审计 → 运行无损切分、标定与 WebGL2 动画开发 → 浏览器特写视觉 QA。
2. **人工负责**：使用任意支持直出 **32-bit RGBA 透明底 PNG** 的图像模型执行提示词、确认观感满意后下载原图（切勿保存带底色的预览截图），并将本地文件路径交给 Agent 继续。
3. **上下文一致性原则**：同一套资产的「基准图 → 全量拆件表 → 局部单件补生」应尽量在**同一生图会话上下文**中完成，以锁死线宽、上色质感与相对尺度。

---

## 标准五阶段工作流

### 阶段一：两步法生成透明底拆解图（核心避返工）

**严禁直接凭空分多次生成零散部件**（极易出现视角透视冲突、比例失衡、配件套不进主体）。始终执行「两步法」：

1. **Step 1 — 先定完整透明底基准图（Master Reference）**
   - 仅包含角色与交互道具本体，纯透明底、无背景、无地面投影、四边留白。
   - 用途：锁死全局视角（如 3/4 侧面）、角色与道具比例、前后空间遮挡、对称肢体的手性与朝向（前景外侧 vs 背景内侧）、配饰贴合弧度。
   - **暂停等待**：给出提示词后停下来等待用户交付基准图路径；拿到图后先分析其空间穿插与动态连接点，再编写 Step 2 提示词。
2. **Step 2 — 基于基准图一次性生成全量分区拆件表（Master Rigging Sheet）**
   - 在单张高分辨率透明画布上按行分区（如：头/眼/口/毛发 → 躯干/服饰/尾部 → 四肢分段关节 → 道具机械件）一次性输出全套可动件，最大程度保证全局线宽与尺度一体性。
   - 必须写入 **5 条拆解图行业铁律**（完整模板与拆件颗粒度见 [references/decomposition-rules.md](./references/decomposition-rules.md)）：
     1. **纯原生透明底**：严禁主动要求绿幕/纯色背景（绿幕抠图会毁掉细睫毛、发丝的半透明抗锯齿边缘）；显式禁止假棋盘格与投影，镂空孔洞内部必须 100% 真透明。
     2. **主体层零残影、单源独占（零重复）**：被子层覆盖的基底（躯干、面部、道具主框架）必须 100% 光滑纯净，严禁残留静态肢体/尾巴；每个可动元素（瞳孔、高光、可动拉杆、领结、下颌缘）仅能出现在唯一图层。
     3. **0° 规范直骨 + 等径匹配**：旋转肢体与连杆在素材态必须 100% 笔直（竖直或水平，严禁预弯曲）；相邻连接段接口管径必须严格一致。
     4. **胶囊圆帽端头 + 根部重叠余量**：所有关节端头与颈口必须为无内部黑圆线的光滑半球形胶囊帽（Capsule Cap），严禁一刀平切（旋转必露三角缝/镂空）或夸张大骨球（旋转必现双球头）。
     5. **近/远侧手性分离 + 真实机械接口**：2.5D 侧视角下前景与背景对称件（左右手、左右腿足、左右对称踏板/握柄）严禁单件复用，需按前景亮面与背景暗面分别绘制；插接件须自带伸缩插管、轴孔或旋入轴杆。

---

### 阶段二：切分前原图硬审查（成本最低的纠错闸门）

拿到用户下载的 PNG 后，**切勿直接开写切分和渲染代码**，必须先过 **Gate 1（Alpha 硬检）** 与 **Gate 2（结构可动性审查）**（完整判定表见 [references/inspection-checklist.md](./references/inspection-checklist.md)）：

1. **Alpha 硬检**：使用 `uv` 运行工具核验 `RGBA` 模式与透明像素占比：
   ```powershell
   uv run --no-project --isolated --with pillow --with numpy python "<skill_dir>/scripts/rgba_sheet_toolkit.py" inspect "<image.png>"
   ```
2. **结构审查与决策**：
   - 存在**结构性硬伤**（如躯干残留静态肢体、多段肢体接不上、大量骨头预弯曲、配件严重画重）→ **直接指出具体缺陷并修正提示词重出**，绝不要靠代码强行擦补。
   - 仅有个别部件透视/手性错误（如单只手反了、单个配饰透视不对）→ **在原会话单件补生替换**，保留其余合格部件。
   - 仅存在极轻微像素毛刺或环绕遮挡需求 → 进入阶段三通过脚本无损精修或 3D 夹心拆分解决。

---

### 阶段三：无损切分、几何标定与 3D 夹心处理

所有 Python 图像处理命令一律通过 `uv run --no-project --isolated --with pillow --with numpy` 执行。

1. **连通域像素级 Mask 切分（禁矩形 BBox 硬裁）**：
   - 先运行 `map` 命令生成带索引编号的总览图，核对分组后用 `slice` 命令按**连通域 Mask + 安全膨胀（`MaxFilter`）**提取，防止相邻密集部件串图，同时 100% 保留原生半透明抗锯齿边缘。
2. **归一化 `u/v` 网格标定（禁拍脑袋填锚点）**：
   - 对每个骨架件和主承载件运行 `grid` 命令生成 `0.1` 步长标定图，精确读取关节起止球心归一化坐标 `(u_start, v_start) → (u_end, v_end)`，用于后续精确反算骨骼缩放比。
3. **环绕结构的 3D 夹心拆分（Sandwich Split）**：
   - 凡是**环绕圆柱/管状主体**的部件（绕颈围巾/衣领、套管卡箍、包裹握把的手），单层贴图无法同时处理前后遮挡；必须沿结构折痕拆分为 `*_back`（主体后）与 `*_front`（主体前）。
   - **红线**：严禁粗暴平切外轮廓描边（会露出无描边断口），严禁切分多边形切过头把前景可见结构误切入后层。
4. **无跨域内嵌资源包**：
   - 每次增改部件 PNG 后，使用 `bundle` 命令重新打包 Base64 JS 资源包，确保 `http://` 服务与双击本地 `file://` 打开均无 CORS 报错。

---

### 阶段四：WebGL2 动画引擎通用装配原则

详细排坑见 [references/rigging-pitfalls.md](./references/rigging-pitfalls.md)，核心原则如下：

1. **防半透明黑边**：纹理上传设 `UNPACK_PREMULTIPLY_ALPHA_WEBGL = false`，片元着色器输出预乘色 `vec4(rgb * a, a)`，混合函数采用 `gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)`。
2. **眼部硬件 Stencil 蒙版**：眼白写入 Stencil Buffer → 在 `STENCIL_TEST` 内绘制纯渐变虹膜、独立缩扩瞳孔、独立弹簧高光 → 关闭蒙版叠加眼睑、笑眼弧、眉与腮红。
3. **骨骼有效长度反算（0.0px 同心咬合）**：绘制高度必须严格按 `drawH = boneLen / (v_end - v_start)`、`pivotY = v_start` 计算，根治双球头与关节错位。
4. **物理刚柔边界与共轴/共铰链约束**：
   - **柔性件**（毛发、飘带、软组织、衣摆）：分配分级 `(stiffness, damping)` 弹簧链 + 细分网格波浪变形，且**根部必须深嵌入父体内部**防运动露缝。
   - **刚性紧固件**（螺栓/铆接在同一刚体上的挂件与支架）：**禁止加独立摇晃弹簧**，必须与父刚体 100% 共享位姿变换，零相对滑动。
   - **斜轴伸缩件**：沿倾角 `θ` 的导轨/套管伸缩时，位移必须严格分解为 `(sin θ · d, cos θ · d)`，禁止写纯竖直偏移。
   - **腔体内嵌件**（口腔/舌头）：必须与父活动颌骨共享同一铰链轴心与开合角，防悬浮穿模。
5. **Z 序防穿帮与视觉层次留白**：
   - 远侧肢体严禁为了“显得握住”而整体提到前景主体上方反压前景；
   - 承托接触关系（如坐姿与座垫）须保留可见接触面，避免上层把承托物完全盖死丧失立体层次。

---

### 阶段五：浏览器高倍局部特写视觉 QA（闭环验收）

**切勿仅凭缩小的全局全屏图放行。** 每次改动必须执行完整 QA 闭环（详细检查清单见 [references/inspection-checklist.md](./references/inspection-checklist.md)）：

1. 浏览器使用递增缓存破除参数（`?v=N`）强制加载最新资源，确认 Console/Page 0 报错；
2. 必须覆盖 **3 种状态截图**：常态基准态（与 Step 1 基准图逐区对比）、极端动作/表情压力态（张嘴/大幅挥动，专查穿模与残影）、透明底棋盘格+骨骼/网格叠加态；
3. 使用工具 `crop` 命令对每个高风险连接区（颈肩配饰、握持与套管、刚性支架、斜轴插口、末端关节）裁剪高倍特写逐像素检查，先量化偏差再微调，再拍同区特写确认闭合。
