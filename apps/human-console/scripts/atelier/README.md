# Super Agent 世界衣橱

在「团队」选择成员，进入「换装」。「品种」内选择性别与品种，「套装」按性别筛选，「颜色」内选择眼睛和头像底色。切换公母时按衣橱位置换套装。服装本身的冠帽已经渲染在布料层，未提供单独的配件或染色操作。保存前的试穿只作用于当前编辑区。

## 数据与显示

- 复用本机的 `human-console:v1:cat-avatars` 和租户、成员身份键。v2 配方新增可选 `wardrobeId`。仅用户明确指定公母时保存 `bodyTypeLocked: true`，旧存档默认不限性别。历史 `outfitId` 用于旧存档映射和旧版兼容。旧存档的对应关系见 [wardrobe.ts](../../src/renderer/contracts/wardrobe.ts)。旧配饰不显示。
- [web.json](web.json) 绑定 20 个场景目录。每款从站姿和桌前两份 Blender 工程直接输出六段动作，按 12 fps 循环采样。名册、创建和换装视图使用 1024 × 1024 动作、1080 × 1080 站姿。列表等小尺寸场景保留 384 × 384 动作。原场景保持只读。小头像单独渲染 256 × 256 近景，以状态环表示四态。全身待命轮播呼吸、伸展和喝茶，其余分别播放打字、小憩和异常动作。
- 每段 H.264 视频为 3 × 3 数据图块。第一格是预乘颜色，其余为透明度、部位、光照、覆盖率、静止空间坐标和五官描线。复用 [03.2 合成器](../../src/renderer/components/wardrobe/compositor/compositor.js)。所有头像共用一个 WebGL2 画布，同一分辨率、服饰与动作共用解码器。窗口隐藏、元素离屏时释放订阅。减少动态效果时使用独立定帧。高清解码失败时可回退到小尺寸动作。动作无法播放时优先合成定帧，保留品种和眼色。WebGL2 不可用或定帧也加载失败时，显示对应套装的透明缩略图 `look.png`。缩略图缺失时显示内置猫咪图标。后两种显示不改变存档。
- 运行时素材在 `src/renderer/assets/wardrobe` 及 `src/renderer/assets/wardrobe-hd`。高清分层视频尺寸为 3072 × 3072，其中角色占一格，照片和视频使用相同的画幅。生产构建使用 Vite 本地 URL，无需启动设计稿服务器或安装 Blender。实际应用只加载当前显示的素材。

## 验证

从 `apps/human-console` 执行。桌面检查使用独立演示数据，检查团队页、保存与重载、换装工坊的 20 套服装和状态切换。设定 `CAT_SHOTS` 为已存在的本地目录可留存界面实拍。

```sh
pnpm check
pnpm exec electron scripts/atelier/check.mjs
pnpm exec electron scripts/atelier/check.mjs --fallbacks
pnpm exec electron scripts/atelier/check.mjs --without-webgl
pnpm exec electron scripts/atelier/roster.mjs
pnpm exec electron scripts/atelier/roster.mjs --measure
```

`--fallbacks` 在独立会话内模拟视频和定帧加载失败，检查换色、套装缩略图和图标。`--without-webgl` 在页面初始化前模拟无法创建 WebGL2 上下文。`--measure` 使用减少动态效果模式检查 20 套衣服的定帧和瞳色。

## 重新导出

桌面应用从 `src/renderer/components/wardrobe/compositor/` 加载合成器和毛色表。根目录下的 `design/` 只用于本机制作。更新设计工程后，将 `model-b/phase2/demo/` 中的 `compositor.js` 和 `coats.js` 同步到应用目录，省略仅用于设计预览的 name 字段。产品界面从语言包读取名称。同步后复测换装。

仅在修改服装母版或数据图块后运行。需要 Blender 5.3、Python 3、FFmpeg 与对应的设计工程。以下两条分别构建常规素材和高清动作。省略款式名可重建全套。仅在中断后继续导出高清动作时使用 `--resume`，否则会跳过先前完成的工程。

```sh
python3 -B scripts/atelier/build.py tang ming
python3 -B scripts/atelier/stage_motion.py tang ming
```

## 共用手型与端杯动作

[手型修正](hands.py) 由 [Blender 导出脚本](shoot.py) 在内存中加载。20 款衣服使用相同的掌形、拇指路径和四指截面，桌前动作保留各自键盘触点的指尖高度。待命时按腕骨局部轴旋转，伸展时逐渐释放。握杯手用杯具坐标刻画指腹，反算到原有骨骼和蒙皮的姿态修正键，另一手按实际杯底高度托住杯子。原始服装工程不写回，直接打开原始工程只会看到历史姿势。

同一镜头同时输出两种动作尺寸时，使用下面的命令。第二条补齐静态全身照与衣橱缩略图，头像不含手部，无需重建。最后一条检查客户端播放帧对应的 Blender 实体几何，检查双手与杯身、杯把是否穿插，并测量拇指、食指、支撑手掌的接触距离。省略款式名可处理全部服装。

```sh
python3 -B scripts/atelier/stage_motion.py --both tang uz-bukhara
python3 -B scripts/atelier/stage.py tang uz-bukhara
blender -b --factory-startup -t 2 --python-exit-code 1 -P scripts/atelier/check_grip.py -- tang uz-bukhara
```

每款检查 40 个播放采样和一个闭环点。测量排除描边外壳，不包含服装与手指的碰撞。仅在手型和采样都不变时使用 `--resume`。
