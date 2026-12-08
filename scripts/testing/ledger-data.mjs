export const blocks = [
  { file: 'sceneryMaterials.test', rows: [
    [65,'R','case','sceneryAssembly.assembleSceneryMaterials 缓存键去重','MED'],
    [78,'R','case','materialDispose.disposeObject3D uniforms 纹理回收','MED'],
    [88,'R','case','playback/mapWorld.dispose 清材质缓存+宿主接线','HIGH'],
    [98,'K','clause','[K-shader: 公式逐字 + test:shader-check 编译门 + uniform 行为半句已行为化] 叶卡管线 uAlphaCut 公式逐字；uniform 数值半句 R-lite → uniform 半句 → DONE：sceneryMaterials.materials.test.ts','MED'],
    [107,'R','case','makeBillboardMaterial occMean/SH 注入 → DONE：sceneryMaterials.materials.test.ts','MED'],
    [115,'R','case','assembleSceneryMaterials 伪/真透明/alphaTest 三分支 → DONE：sceneryMaterials.materials.test.ts','MED'],
    [128,'R','case','blendLayer 软 alpha+缓存键；bake SSOT 半句 K → DONE：sceneryMaterials.materials.test.ts（软 alpha+缓存键）','MED'],
    [144,'K','clause','[K-shader: 公式逐字 + test:shader-check 编译门 + uniform 行为半句已行为化] GLSL 双采样逐字；animLayerMats+uTime 接线 R','MED'],
    [169,'R','case','vehicleRuntime GLB 失败告警+proxy 保留 → DONE：playback/vehicleRuntime.failure.test.ts（Wave 1）','HIGH'],
    [183,'K','case','shader varying 声明完整性（shader-lint 类）','MED'],
    [208,'K','clause','[K-shader: 公式逐字 + test:shader-check 编译门 + uniform 行为半句已行为化] env 反射公式逐字；mapLighting 接线 R','MED'],
    [233,'K','clause','[K-shader: 公式逐字 + test:shader-check 编译门 + uniform 行为半句已行为化] 水体 MEDIUM 公式逐字；路由 R → 路由 → DONE：sceneryMaterials.materials.test.ts','MED'],
    [260,'R','case','mapWorld IBL+会话分离释放 → DONE：mapWorld.behavior.test.ts','MED'],
    [282,'K','clause','[K-shader: 公式逐字 + test:shader-check 编译门 + uniform 行为半句已行为化] lightmap 公式逐字；LM 材质路由 R → LM 路由 → DONE：sceneryMaterials.materials.test.ts','MED'],
    [317,'K','clause','[K-shader: 公式逐字 + test:shader-check 编译门 + uniform 行为半句已行为化] detail 层公式逐字；缓存键/patch 路由 R → 路由 → DONE：sceneryMaterials.materials.test.ts','MED'],
    [354,'R','case','mapLighting.applyMapLightingCore 行为 → DONE：mapWorld.behavior.test.ts；宿主接线子句窄化保留','MED'],
    [374,'K','clause','静态 gamma 直通公式逐字','MED'],
    [391,'R','case','mapWorld 占位地面/网格 → DONE：mapWorld.behavior.test.ts','LOW'],
    [404,'K','clause','[K-shader: 公式逐字 + test:shader-check 编译门 + uniform 行为半句已行为化] tank ambient 公式逐字；patchTankMaterial 幂等 R-lite → R-lite → DONE：sceneryMaterials.materials.test.ts','MED'],
    [422,'R','case','createSceneCore toneMapping/exposure → PARTIAL：窄化保留宿主接线子句（F3 Integration Contract，无注入点）','MED'],
    [435,'K','clause','[K-shader: 公式逐字 + test:shader-check 编译门 + uniform 行为半句已行为化] ground varyings lint；无副本半句 D(groundPass:34)','MED'],
    [457,'R','case','各 owner colorSpace 行为断言 → DONE：sceneryMaterials.materials.test.ts','MED'],
    [489,'K','case','贴花移除负面守卫','LOW'],
    [497,'R','case','terrainMesh.buildAdaptiveTerrain+mapWorld LOD → DONE：terrainMesh.test.js + playback/mapWorld.lifecycle.test.ts；K 余量负面守卫窄化保留','HIGH'],
    [599,'K','clause','[K-shader: 公式逐字 + test:shader-check 编译门 + uniform 行为半句已行为化] decal 公式逐字；路由 R(groundPass:270/297 已覆盖主体)','MED'],
    [635,'K','case','接缝补偿移除负面守卫','LOW'],
    [648,'K','case','三角删除移除负面守卫','LOW'],
    [657,'K','clause','[K-shader: 公式逐字 + test:shader-check 编译门 + uniform 行为半句已行为化] blendByAngle 公式逐字；材质标志 R → 材质标志 → DONE：sceneryMaterials.materials.test.ts','MED'],
    [679,'K','clause','[K-shader: 公式逐字 + test:shader-check 编译门 + uniform 行为半句已行为化] 海岸线公式逐字；makeWaterCoast uniform R → uniform → DONE：groundPass.behavior.test.ts','MED'],
    [728,'R','case','collectWaterSurfaces/makeUnderWater 边界','MED'],
    [759,'K','case','细分判据负面守卫','LOW'],
    [773,'R','case','groundPass.behavior.test.ts 运行 HEIGHT_BLEND 校验 Vector4；test:shader-check 对照双分支离屏像素，捕获 vec4→float 与取层色故障','MED'],
    [788,'R','case','mapLighting 曝光归一 clamp','MED'],
    [804,'R','case','水面材质标志；SSOT 半句 D(sceneryAssemblyRules.test) → DONE：sceneryMaterials.materials.test.ts','MED'],
    [831,'R','case','createSceneCore logdepth → PARTIAL：窄化保留宿主接线子句（F3 Integration Contract，无注入点）；shader-lint PK','LOW'],
    [860,'R','case','assembleSceneryMaterials Lambert 曝光 → DONE：sceneryMaterials.materials.test.ts','LOW'],
    [866,'K','clause','[K-shader: 公式逐字 + test:shader-check 编译门 + uniform 行为半句已行为化] sky 公式逐字；sky-vs-water 路由 R → 路由 → DONE：sceneryMaterials.materials.test.ts','MED'],
    [919,'R','case','applyMaterialTextureAnisotropy 行为 → DONE：sceneryMaterials.materials.test.ts','LOW'],
    [931,'K','case','flatShading 负面守卫','LOW'],
    [942,'K','case','bake SSOT 守卫','LOW'],
    [984,'R','case','glbParts.collectGlbParts hullGroup → DONE：playback/vehicleRuntime.pose.test.ts','MED'],
    [1007,'R','case','vehicleRuntime suspension 404→刚体 → DONE：playback/vehicleRuntime.pose.test.ts','MED'],
    [1020,'R','case','poseGlb 解算+seek snap → DONE：playback/vehicleRuntime.pose.test.ts；宿主接线子句窄化保留','HIGH'],
    [1035,'R','case','applyGlbToggle(false) 释放 → DONE：playback/vehicleRuntime.pose.test.ts','MED'],
    [1040,'R','case','fail-closed 轮数+克隆 → DONE：playback/vehicleRuntime.pose.test.ts','MED'],
    [1055,'R','case','履带 UV 偏移不折叠 → DONE：playback/vehicleRuntime.pose.test.ts','MED'],
    [1065,'R','case','履带速率实测斜率 → DONE：playback/vehicleRuntime.pose.test.ts','MED'],
    [1077,'R','case','advancePlaybackTime NaN/END → DONE：playback/util.behavior.test.ts；宿主接线子句窄化保留','MED'],
    [1082,'R','case','setSpeed 表值门控 → PARTIAL：窄化保留宿主接线子句（F3 Integration Contract，无注入点）','LOW'],
    [1086,'R','case','onResize setSize → PARTIAL：窄化保留宿主接线子句（F3 Integration Contract，无注入点）','LOW'],
    [1094,'K','case','单 context/render（宿主无注入点，#888 备忘）','LOW'],
    [1107,'R','case','battleRuntime FX 对象池 → DONE：playback/battleRuntime.fx.test.ts','MED'],
    [1128,'R','case','labelsRuntime 弹匣门控 → DONE：playback/labelsRuntime.gating.test.ts','MED'],
    [1142,'R','case','HUD 节流（宿主接线 #888） → PARTIAL：窄化保留宿主接线子句（F3 Integration Contract，无注入点）','LOW'],
    [1150,'R','case','hudFeed 游标/升序 → DONE：playback/hudFeed.behavior.test.ts','MED'],
    [1160,'R','case','资产并发 ≤4 → DONE：playback/util.behavior.test.ts','MED'],
    [1166,'R','case','poseGlb scratch 复用；源码负面子句 D → DONE：playback/vehicleRuntime.pose.test.ts','MED'],
    [1180,'R','case','battleRuntime.isActive 真值表 → DONE：playback/battleRuntime.fx.test.ts','MED'],
    [1201,'R','case','sampleVehiclePoseGame 缺列→0 → DONE：playback/vehicleRuntime.pose.test.ts','MED'],
    [1213,'R','case','pose 通道覆盖回退；重复子句 D → DONE：playback/vehicleRuntime.pose.test.ts','MED'],
    [1222,'R','case','pose roll 负号约定 → DONE：playback/vehicleRuntime.pose.test.ts','MED'],
    [1231,'D','case','与 1222 同行为，删除重复 → DONE（重复删除）','MED'],
    [1240,'R','case','battleRuntime 弹道队伍色 → DONE：playback/battleRuntime.fx.test.ts','LOW'],
    [1246,'D','case','tracerSpanSecs 已是行为（删源码半句） → DONE（源码半句已删，行为由 battleFx.test.js 覆盖）','MED'],
    [1265,'R','case','boundary/bases 标记 toneMapped:false → DONE：playback/markers.toneMapped.test.ts','MED'],
    [1283,'R','case','sessionLifecycle 预热时序 → DONE：playback/sessionLifecycle.prewarm.test.ts','HIGH'],
    [1295,'R','case','perfProbe watchdog → DONE：playback/occlusionTracer.behavior.test.ts（watchdog）','LOW'],
    [1306,'D','case','disposeSceneGroup 已是行为 → DONE（已是行为，删源码半句）','MED'],
    [1333,'R','case','mapWorld LOD 迟滞 → DONE：playback/mapWorld.lifecycle.test.ts（Wave 1）','HIGH'],
    [1344,'R','case','assembleMapScenery stale 检查 → DONE：playback/mapWorld.lifecycle.test.ts（Wave 1）','HIGH'],
    [1351,'D','case','源码卫生守卫（行为并入 1007 改写） → DONE：并入 playback/vehicleRuntime.pose.test.ts（beltW 声明序）','LOW'],
    [1356,'R','case','LM 材质指纹缓存 → DONE：sceneryMaterials.materials.test.ts','MED'],
    [1366,'D','case','与 1035 同行为，删除重复 → DONE（与 1035 重复删除）','MED'],
    [1375,'R','case','履带按链比较 → DONE：playback/vehicleRuntime.pose.test.ts','MED'],
  ]},
  { file: 'groundPass.test', rows: [
    [35,'D','case','导出形状由行为测试消费（loadTerrain 等）','LOW'],
    [45,'K','case','SSOT 无本地副本（#888 接线守卫）','MED'],
    [64,'K','case','bake SSOT','LOW'],
    [81,'D','case',':116-134 已行为','LOW'],
    [88,'R','case','setupGroundTextures 行为','MED'],
    [138,'R','case','buildCorridorRefineMask 行为','MED'],
    [165,'K','case','bake 接线','LOW'],
    [172,'K','case','bake 负面守卫','LOW'],
    [180,'K','case','bake 接线','LOW'],
    [185,'R','clause','顺序子句删（行为已在 :198-352）','MED'],
    [396,'K','case','bake meta','LOW'],
    [408,'K','case','bake 生命周期（行为半句已测）','HIGH'],
    [442,'D','case','已是行为','LOW'],
    [455,'K','case','bake 生命周期','LOW'],
    [464,'D','case','诊断已是行为','LOW'],
    [490,'D','case','诊断已是行为','LOW'],
    [508,'D','case','诊断已是行为','LOW'],
    [519,'D','case','诊断已是行为','LOW'],
  ]},
  { file: 'playbackScene.occlusion.test', rows: [
    [8,'D','case','纯函数已是行为（迁 import 到 playback/pure）','MED'],
    [16,'D','case','同上','MED'],
    [22,'D','case','同上','MED'],
    [35,'R','case','labelsRuntime 候选 raycast+occlGrid 生命周期','HIGH'],
    [46,'R','case','battleRuntime 镜像向量','MED'],
    [53,'R','case','tracer 完成门/ribbon/impact 一次','HIGH'],
    [63,'R','case','muzzle/impact 方向','MED'],
    [74,'D','case','footprint 已是行为','MED'],
    [81,'D','case','同上','MED'],
    [91,'D','case','同上','MED'],
    [101,'R','case','mapAssets footprint 注册','MED'],
    [105,'R','case','updateDestructibles 回退','HIGH'],
    [110,'R','case','perfProbe destroy','LOW'],
    [124,'R','case','armorHighlight.lifecycle.test.ts + battleMarkerRuntime.wiring.test.ts：开镜门控及主 pass 先于装甲','MED'],
    [132,'R','case','瞄准点来源','MED'],
    [140,'R','case','suspension 只标 stale','MED'],
    [149,'D','case','prefOf 单测在别处','LOW'],
    [153,'R','case','精确挂载配置','MED'],
    [160,'R','case','recorderCameraRuntime.scheduling.test.ts + sceneState.renderSettings.test.ts：退出开镜／关闭设置释放 RT','MED'],
    [167,'R','clause','与 160 同 case 子句','MED'],
    [176,'R','case','遮挡剔除 AABB 优先','MED'],
    [186,'K','clause','[K-shader: 公式逐字 + 编译门] spacedRect GLSL 逐字；RT bucket R-lite','MED'],
    [200,'R','clause','perfFrame 接线（并入 124 harness）','LOW'],
    [208,'R','case','occluderRoots 语义清单','MED'],
    [224,'R','case','recorderCameraRuntime.scheduling.test.ts：开镜预热与切回街机释放','MED'],
    [230,'R','case','零遮挡快路径','MED'],
    [238,'R','case','RT 收缩迟滞','MED'],
  ]},
  { file: 'playbackScene.staticFreeze.test', rows: [
    [16,'R','case','assembleMapScenery 矩阵冻结','MED'],
    [23,'R','case','poseGlb 不全树更新','MED'],
    [45,'K','case','[K-shader: shader-lint 类（编译门覆盖语法面）] USE_INSTANCING shader-lint','MED'],
    [59,'R','case','批合节点移出','MED'],
    [67,'R','case','D_ 实例隐藏','MED'],
    [75,'R','case','倒树矩阵+回退','HIGH'],
    [91,'R','case','实例矩阵批量上传','MED'],
    [101,'R','case','dynres 门控','LOW'],
  ]},
  { file: 'labelOcclusion.test', rows: [
    [20,'R','case','labelsRuntime occluded 标志；CSS 消费子句 K','MED'],
    [31,'D','clause','常量半句已行为；overlay 接线 K（组件测试）','MED'],
    [39,'R','case','LOS 步进+候选 cell','MED'],
    [50,'R','case','blockers 不含车辆','MED'],
    [58,'R','case','occlStride 自适应','MED'],
    [64,'D','case','并入 20 harness','MED'],
    [71,'R','case','raycaster.far 还原','MED'],
  ]},
  { file: 'pickDebug.test', rows: [
    [137,'R','case','pointerdown 全记录','MED'],
    [144,'R','case','up 序+slop','MED'],
    [156,'R','case','pickReport 实例归属','MED'],
    [167,'R','case','mapWorld.dispose 释放','HIGH'],
    [180,'R','case','可破坏物 stale','HIGH'],
    [230,'D','case','ReferenceError 已修；formatPickReport 覆盖','LOW'],
    [237,'R','case','pick 失败可见','MED'],
  ]},
  { file: 'seekPointer.test', rows: [
    [13,'D','case','firstIndexAfter 已是行为（owner 即本模块）','MED'],
    [59,'R','case','transientFeedback3d/battleRuntime seek 游标 → DONE：battleRuntime.seek.test.ts + 故障注入验证（Wave 1 Pilot）','HIGH'],
    [66,'R','case','clear 清态不回放 → DONE：battleRuntime.seek.test.ts + 故障注入验证（Wave 1 Pilot）','HIGH'],
    [79,'R','case','buildBoundary null → DONE：createBoundaryBand 行为测试（Wave 1 Pilot）','MED'],
    [83,'R','clause','调用点权威来源守卫窄化（Integration Contract，F3）→ DONE（窄化保留）','MED'],
    [101,'R','case','相机钳制 → DONE：playback/cameraTerrainClamp.clamp.test.js（行为测试）','MED'],
    [109,'D','clause','并入 101 行为 fixture → DONE','MED'],
  ]},
  { file: 'supremacyPoints.test', rows: [
    [18,'D','case','pointsAt 已是行为','MED'],
    [55,'R','case','hudFeed 残留清空','HIGH'],
    [69,'R','case','teardown 归零+clearBases','MED'],
    [87,'R','case','中立 base 白色','LOW'],
    [96,'K','case','调色板单声明守卫','LOW'],
    [105,'R','case','弹道调色板注入契约','MED'],
  ]},
  { file: 'rosterState.test', rows: [
    [{from:22,to:130},'D','case','rosterState.js 行为测试覆盖','MED'],
    [133,'R','case','hudFeed.roster.test.ts：场景死亡 resolver 驱动 roster 投影','MED'],
    [140,'R','case','hudFeed.roster.test.ts：会话 reset 不写旧名册','MED'],
    [{from:147,to:251},'D','case','rosterState.js 行为测试覆盖','MED'],
  ]},
  { file: 'treadMarks.test', rows: [
    [20,'R','case','tick→updateTrails 接线（#888）','MED'],
    [23,'R','case','paused 即时生效','MED'],
    [26,'R','clause','与 23 同 case','MED'],
    [31,'R','case','writeTreadBuffer 槽位/隐藏','MED'],
    [43,'D','case','常量导入已是行为','LOW'],
    [46,'R','case','乱序槽位 alpha','MED'],
    [53,'R','case','off→on 重置','MED'],
    [56,'R','case','fround 门控','MED'],
    [62,'R','case','dispose spies','MED'],
    [{from:79,to:398},'D','case','treadMarks 纯函数行为主体','LOW'],
  ]},
  { file: 'tankViewer.distance.test', rows: [[24,'K','case','setDistance 通过生产 bindTankTransport 锁定取景与后续稳定性','MED']]},
  { file: 'tankViewer.cameraPreset.test', rows: [
    [62,'K','case','preserveView（宿主 glue）','MED'],
    [102,'K','case','preset 枪姿','MED'],
    [116,'K','case','完整 preset（纯 math 已由 cameraPresets.test.ts 覆盖）','MED'],
  ]},
  { file: 'tankViewer.collisionBoxFailsafe.test', rows: [
    [15,'R','case','缺盒 fail-closed → PARTIAL：窄化 Integration Contract 守卫（window 旗标闭包无注入点，F3）；行为面由 shotResultCard/armorInspectorChance 覆盖','HIGH'],
    [26,'R','case','blockedNoPrimary → DONE：行为面由 shotResultCard.test.ts:191 + armorInspectorChance.test.js:220 覆盖；宿主接线子句保留在窄化守卫','MED'],
    [32,'R','case','无 mesh-AABB 回退 → PARTIAL：并入 :15 窄化守卫（负面断言）','HIGH'],
    [37,'R','case','1/255 量化 → DONE：viewer/shotReplay.quantization.test.ts（decodeB255 等价抽取）','MED'],
  ]},
  { file: 'armorCollisionPack.test', rows: [
    [710,'R','case','初始接受阈值（行为在 :722，viewer 侧 judgment harness）','MED'],
    [753,'K','case','[K-shader: 导出 GLSL 模板串=shader 编译输入契约 + 编译门] 导出 GLSL 模板串 sentinel','MED'],
  ]},
  { file: 'heHeatmapProjection.test', rows: [
    [26,'R','case','heatmap excludeMaterial','MED'],
    [30,'K','clause','[K-shader: 公式逐字 + 编译门] HE 伤害公式逐字','MED'],
    [39,'R','clause','judgment 半句 R；GLSL PK','MED'],
    [63,'R','case','heatmap handle uniform 刷新','MED'],
    [76,'R','case','dispose 后可重建','HIGH'],
    [85,'R','case','equipment 清理解耦','MED'],
    [98,'R','case','exit 顺序','MED'],
    [106,'R','case','fxScene/renderOrder','MED'],
    [129,'D','case','heSplash:21+armorCollisionPack grid 覆盖','MED'],
    [134,'R','clause','judgment 合并；卡宽 CSS PK','LOW'],
    [142,'R','case','RT 饱和→heDamageNorm 0','MED'],
  ]},
  { file: 'heSplash.test', rows: [[29,'D','clause','源码串子句删，行为半句保留','MED']]},
  { file: 'collisionView.test', rows: [[217,'D','clause','façade 文本子句删（行为半句同 case 已断言）','LOW']]},
  { file: 'MapPreview3DPane.wiring.test', rows: [
    [15,'R','case','mount：loadMapOnly 隔离','HIGH'],
    [24,'R','case','segmented 控制','LOW'],
    [32,'R','case','mapId 键控','MED'],
    [39,'R','case','destroyScene 不动标注','MED'],
    [48,'R','case','bases 三触发','MED'],
    [61,'R','case','spawns 三触发','MED'],
    [74,'R','case','uiProfile 重着色','MED'],
    [85,'R','case','loadMapOnly 会话门控','HIGH'],
  ]},
  { file: 'BattlePlaybackHud.test', rows: [
    [53,'K','case','[K-css: grid 布局契约，PR #946 遮挡收纳态测+现有 browser gate 覆盖风险面] HUD CSS 契约','LOW'],
    [117,'K','clause','[K-css: 对齐/布局契约] .pb-hud-value CSS','LOW'],
    [186,'K','case','[K-css: 堆叠布局契约] .pb-hud-points CSS','LOW'],
  ]},
  { file: 'PlaybackRoster.test', rows: [
    [142,'K','case','[K-css: 尺寸/结构契约] HP bar CSS','LOW'],
    [161,'K','case','[K-css: flex 收缩契约] tank 列 CSS','LOW'],
    [185,'K','clause','[K-css: dense 布局契约] dense CSS 半句；行为半句 D-existing','LOW'],
  ]},
  { file: 'TankConfigPanel.layout.test', rows: [
    [{from:1,to:9999},'K','case','[K-css: 移动布局契约，44px 触控覆盖等既有门禁覆盖风险面] TankConfigPanel 移动布局 CSS','LOW'],
  ]},
  { file: 'agent-theme-css.test', rows: [
    [108,'K','case','token 自检 meta','LOW'],
    [112,'R','case','禁色值 custom-prop：stylelint 自定义规则','MED'],
    [{from:129,to:146},'R','case','var() 完整性：stylelint 自定义规则（逐字复用本测试逻辑）','MED'],
    [150,'R','case','别名契约：自定义规则或保留','MED'],
    [173,'D','case','stylelint color-no-hex/function-disallowed 覆盖；#canvas-container 转 inline disable','MED'],
    [199,'R','case','收藏车边框优先级：browser gate','MED'],
    [209,'K','case','tankViewer 内联标记色 sync 契约','MED'],
  ]},
  { file: 'light-theme-source-regression.test', rows: [
    [36,'R','case','负半句 stylelint；正半句 browser gate','MED'],
    [45,'R','case','同上拆分','MED'],
    [55,'K','case','ProfilePage 在 stylelint legacy 基线','MED'],
    [62,'K','case','MarkdownContent 在 legacy 基线','MED'],
    [70,'R','case','负半句 stylelint；正半句 gate','MED'],
    [78,'K','case','所有权守卫+legacy 基线','MED'],
  ]},
  { file: 'glass-accessibility.test', rows: [
    [24,'R','case','home-glass-accessibility 三组媒体偏好验证动态表面 token','MED'],
    [32,'D','case','browser-home-reduced-motion.mjs:274 computed 门禁','MED'],
    [38,'R','case','home-glass-accessibility 验证对比偏好动态 border-strong','MED'],
    [48,'D','case','块序→双偏好 computed 门禁 :286-292','MED'],
    [52,'D','case','stylelint 覆盖 app-shell.css','MED'],
    [59,'D','case','browser-home-reduced-motion.mjs:265-266/316','MED'],
  ]},
  { file: 'corner-shape.test', rows: [
    [25,'R','case','radius+corner-shape 配对：自定义规则+index.html 构建检查','MED'],
    [36,'R','case','squircle @supports：browser gate','MED'],
  ]},
  { file: 'hof-admin-tabs-css.test', rows: [
    [18,'K','case','CSS 所有权守卫','MED'],
    [26,'R','case','browser-hof-admin-tabs：桌面实际滚动吸顶，320px 横向可达；sticky→relative 失败','MED'],
  ]},
  { file: 'replay3d-hud-layout.test', rows: [
    [15,'R','case','browser-replay3d-hud：SegmentedControl 狭宽夹具滚动末项；overflow-x:auto→hidden 失败','MED'],
    [21,'R','case','browser-replay3d-hud：SegmentedControl coarse 命中区尺寸','MED'],
  ]},
  { file: 'color-contrast.test', rows: [
    [{from:136,to:160},'K','case','WCAG 计算本身即行为测试','MED'],
    [170,'K','case','token 级对比度计算','MED'],
    [189,'D','case','browser-battle-data-spawn-bar.mjs:63-65 computed 严格包含','MED'],
    [205,'K','case','寒冬继承 bug 守卫+计算半句','MED'],
  ]},

  { file: 'replay-capabilities.test', rows: [[16,'K','case','审计范围外：负面/契约守卫（server 无 parser 不拉产物）','LOW']] },
  { file: 'navigation-context.test', rows: [[28,'K','case','审计范围外：magic-string 负面守卫','LOW']] },
  { file: 'navigationPressedFeedback.test', rows: [[27,'K','case','CSS 顺序契约（pressed>hover），stylelint 不可表达；PR #953 已有取消语义取证','LOW']] },
  { file: 'AgentArmorView.dom-contract.test', rows: [
    [{from:37,to:900},'K','case','审计范围外：组件 DOM/集成契约组（材质口径/判定 fail-closed/配置接线/tooltip i18n）+ shader 公式 PK 子句；逐例深改写随组件契约专题另行评估','MED'],
  ] },
  { file: 'AgentTankopedia.baseline.test', rows: [[7,'K','case','审计范围外：组件状态契约（delta 基线清空）','LOW']] },
  { file: 'AppSheet.test', rows: [[106,'K','case','[K-motion: reduced-motion 退场契约，PR #952 已加浏览器退场断言] 退场动画源码契约（reduced-motion 语义）；CSS/动画类提请复核','LOW']] },
  { file: 'PlayerRatingRadar.test', rows: [[165,'K','case','[K-css: 图表几何契约] CSS 几何（grid 可见半径）；无 JS owner','LOW']] },
  { file: 'ProfilePage.test', rows: [[1071,'K','case','源码不变量守卫（finally pending 清理身份检查）','MED']] },
  { file: 'Replay3DPane.test', rows: [[1412,'K','case','[K-css: 滚动容器契约，PR #946 收纳态测覆盖] DOM 结构契约（名册非独立滚动容器）；PR #946 已有遮挡收纳态测','LOW']] },
  { file: 'ReplayWorkspace.test', rows: [[405,'K','case','确认替换/取消语义（guide 流程契约）','MED'],
    [425,'K','case','取消中止在途采样（guide 流程契约）','MED']] },
  { file: 'TankResearchPanel.layout.test', rows: [[14,'K','case','[K-css: 窄屏堆叠布局契约，既有移动 browser 门禁覆盖风险面] 窄屏覆盖 has-side 布局','LOW']] },
  { file: 'data-version-wiring.test', rows: [
    [30,'K','case','审计范围外：资产 origin 统一经 assetBase（接线守卫）','MED'],
    [47,'K','case','审计范围外：侧栏/More 页布局接线','LOW']] },
  { file: 'index-firstpaint.test', rows: [[49,'K','case','审计范围外：首屏主题覆盖契约','LOW']] },
  { file: 'encode.test', rows: [[39,'K','case','审计范围外：CSV BOM 契约（编码器行为面另有单测）','LOW']] },
  { file: 'extractor.test', rows: [[{from:241,to:640},'K','case','审计范围外：数据契约组（资产产物/_metadata 契约，审计明文保留）','LOW']] },
  { file: 'texture-bake.test', rows: [[165,'K','case','审计范围外：数据契约（bake 库无网络调用负面守卫）','LOW']] },
  { file: "agent-wasm-loader.test", rows: [
    ["agent-wasm-loader:54","K","case","WASM 构建版本路径与发布契约","MED"],
  ]},
  { file: "BattlePlayback.coordinate.test", rows: [
    ["BattlePlayback.coordinate:17","R","case","2.5D 生产投影与标记、碰撞、瞬态接线，需执行行为接替","MED"],
    ["BattlePlayback.coordinate:29","R","case","标注逆投影和文字正投影，需执行行为接替","MED"],
    ["BattlePlayback.coordinate:35","K","case","MapRenderRect 屏幕空间所有权","MED"],
  ]},
  { file: "BattlePlayback.integration.test", rows: [
    ["BattlePlayback.integration:608","R","case","当前 part01 运行真实挂载，比较双方阵亡标记的 hull/turret SVG 层","MED"],
    ["BattlePlayback.integration:702","R","case","当前 part01 运行真实挂载，核对 Tier X 专用车体及炮塔 DOM","MED"],
    ["BattlePlayback.integration:1182","R","case","当前 part02 保留真实坐标与 renderBox 接线文本；需要生产投影故障证据","MED"],
  ]},
  { file: "PlaybackTimeline.test", rows: [
    ["PlaybackTimeline:47","R","case","Browser Interaction 真实 2D/3D 宿主验证宽度、外边距与 touch-action","MED"],
  ]},
  { file: "PlaybackVehicleLabel.test", rows: [
    ["PlaybackVehicleLabel:160","R","case","HP 与 reload 同宽的 token 依赖，需浏览器变量扰动","MED"],
  ]},
  { file: "PlayerDetailDrawer.test", rows: [
    ["PlayerDetailDrawer:448","R","case","桌面顶栏偏移与手机 sheet 层级，需真实宿主覆盖","MED"],
    ["PlayerDetailDrawer:589","K","case","导出与 Drawer 的数据及按需载入所有权","MED"],
  ]},
  { file: "map2dOverlay.test", rows: [
    ["map2dOverlay:343","K","case","地图清单生成与 bundle 输入契约","MED"],
  ]},
  { file: "geckoBridgeOriginGate.test", rows: [
    ["geckoBridgeOriginGate:79","K","case","Android/Gecko 来源安全配置契约","MED"],
    ["geckoBridgeOriginGate:92","K","case","Gecko 端口匹配限制下的统一来源配置契约","MED"],
  ]},
  { file: "agent-wasm-smoke.test", rows: [
    ["agent-wasm-smoke:83","K","case","可执行 WASM SHOT 输出契约与能力探测","MED"],
  ]},
  { file: "ui-dependency-ownership.test", rows: [
    ["ui-dependency-ownership:61","K","case","依赖、断点、持久化所有权","MED"],
  ]},
  { file: "vite-proxy.test", rows: [
    ["vite-proxy:113","K","case","Android 构建发布门禁所需的打包契约","MED"],
  ]},
];

/** 固定清单完整 Before/After 审计（2026-12-09，ci-gate workflow_dispatch）。 */
export const probeAudit = {
  runId: 48104431202,
  beforeCommit: '50103803f87005358c7e0c5a3b611cb434182cb6',
  afterCommit: '8a281b235df07f4443522ff6e14032a5cc48bebf',
  conclusion: 'success',
};

/** 延续历史 case 身份，按实际接替的子句记录。 */
export const migrations = [
  {
    "behaviorId": "armor-empty-occluders",
    "legacy": {
      "commit": "67fdb2be",
      "testFile": "frontend/src/scene/playbackScene.occlusion.test.js",
      "caseId": "playbackScene.occlusion:228",
      "clauses": [
        "empty-world-draw"
      ]
    },
    "disposition": "R",
    "validationStatus": "DONE",
    "runtimeEvidence": probeAudit,
    "fixtures": [],
    "oracles": {
      "before": [
        {
          "runner": "vitest",
          "file": "frontend/src/scene/playbackScene.occlusion.test.js",
          "name": "Sniper 穿深着色接线 > 零遮挡快速路径：走廊内无遮挡物时跳过世界深度重绘",
          "assertions": [
            "    expect(hl).toMatch(/object\\.layers\\.enable\\(OCCLUDER_LAYER\\)\\s*\\n\\s*count\\+\\+/)",
            "    expect(hl).toMatch(/const count = markOccluders\\(camera, vehicle, view, roots\\)/)",
            "    expect(hl).toMatch(/if \\(count === 0\\) return/)"
          ]
        }
      ],
      "after": [
        {
          "runner": "vitest",
          "file": "frontend/src/scene/playback/armorHighlight.renderer.test.js",
          "name": "armor renderer execution > skips world render for only the target and retains wall/vehicle occluders",
          "assertions": [
            "    expect(f.renderer.render.mock.calls.filter(([scene]) => scene === f.scene), '[827:no-world-depth]').toHaveLength(0)",
            "    f.frame.occluderRoots = [f.glb, wall]\n    f.renderer.render.mockClear()\n    f.effect.render(f.frame)\n    expect(f.renderer.render.mock.calls.filter(([scene]) => scene === f.scene), '[827:world-depth-with-wall]').toHaveLength(1)"
          ]
        }
      ]
    },
    "probeIds": [
      "armor-empty-depth-pass",
      "armor-occluder-count-rename",
      "armor-occluders-not-counted"
    ]
  },
  {
    "behaviorId": "armor-rt-shrink",
    "legacy": {
      "commit": "67fdb2be",
      "testFile": "frontend/src/scene/playbackScene.occlusion.test.js",
      "caseId": "playbackScene.occlusion:236",
      "clauses": [
        "shrink-after-ninety-frames",
        "quarter-bucket-area",
        "restart-after-release"
      ]
    },
    "disposition": "R",
    "validationStatus": "DONE",
    "runtimeEvidence": probeAudit,
    "fixtures": [],
    "oracles": {
      "before": [
        {
          "runner": "vitest",
          "file": "frontend/src/scene/playbackScene.occlusion.test.js",
          "name": "Sniper 穿深着色接线 > RT 收缩滞回：需求持续减半才重建，防近距全尺寸 RT 挂满会话",
          "assertions": [
            "    expect(hl).toMatch(/rtW \\* rtH \\* 4 <= stateRT\\.width \\* stateRT\\.height/)",
            "    expect(hl).toMatch(/\\+\\+rtShrinkStreak >= 90/)"
          ]
        }
      ],
      "after": [
        {
          "runner": "vitest",
          "file": "frontend/src/scene/playback/armorHighlight.renderer.test.js",
          "name": "armor renderer execution > allocates bucketed targets, grows for a closer view, and releases each once",
          "assertions": [
            "    expect(newDispose.map(fn => fn.mock.calls.length), '[827:rt-before-shrink-boundary]').toEqual([0, 0])",
            "    expect(newDispose.map(fn => fn.mock.calls.length), '[827:rt-at-shrink-boundary]').toEqual([1, 1])"
          ]
        },
        {
          "runner": "vitest",
          "file": "frontend/src/scene/playback/armorHighlight.renderer.test.js",
          "name": "requires 90 uninterrupted frames at a quarter of the allocated bucket area",
          "assertions": [
            "expect(renderTargetAt(f, 42, 90), '[827:rt-over-quarter]').toBe(large)",
            "expect(renderTargetAt(f, 50, 89), '[827:rt-interrupted-streak]').toBe(large)",
            "expect(shrunk, '[827:rt-quarter-shrink]').not.toBe(large)"
          ]
        },
        {
          "runner": "vitest",
          "file": "frontend/src/scene/playback/armorHighlight.renderer.test.js",
          "name": "starts the shrink window over after the render targets are released",
          "assertions": [
            "expect(renderTargetAt(f, 50, 89), '[827:rt-before-release]').toBe(beforeRelease)",
            "expect(renderTargetAt(f, 50, 89), '[827:rt-after-release-limits]').toBe(recreated)",
            "expect(renderTargetAt(f, 50), '[827:rt-after-release-shrink]').not.toBe(recreated)"
          ]
        }
      ]
    },
    "probeIds": [
      "armor-rt-shrink-at-89",
      "armor-rt-shrink-at-91",
      "armor-rt-exact-quarter-excluded",
      "armor-rt-over-quarter-admitted",
      "armor-rt-shrink-not-reset"
    ]
  },
  {
    "behaviorId": "glass-surface-token",
    "legacy": {
      "commit": "67fdb2be",
      "testFile": "frontend/src/styles/glass-accessibility.test.js",
      "caseId": "glass-accessibility:23",
      "clauses": [
        "tier-surface-dependency"
      ]
    },
    "disposition": "R",
    "validationStatus": "DONE",
    "runtimeEvidence": probeAudit,
    "fixtures": [],
    "oracles": {
      "before": [
        {
          "runner": "vitest",
          "file": "frontend/src/styles/glass-accessibility.test.js",
          "name": "app-shell.css 玻璃表面可访问性降级（F-05） > reduce 块把每个玻璃档位映射到对应的不透明语义表面 token",
          "assertions": [
            "      expect(reduce).toContain(`.surface-glass-${tier} { background: var(--color-surface-${tier}); }`)"
          ]
        }
      ],
      "after": [
        {
          "runner": "browser",
          "file": "frontend/scripts/browser-home-reduced-motion.mjs",
          "name": "home-glass-accessibility",
          "fixtures": [
            "frontend/scripts/browser-probe-report.mjs"
          ]
        }
      ]
    },
    "probeIds": [
      "glass-tier-two-hardcoded",
      "glass-contrast-tier-three-uses-tier-two"
    ]
  },
  {
    "behaviorId": "glass-border-token",
    "legacy": {
      "commit": "67fdb2be",
      "testFile": "frontend/src/styles/glass-accessibility.test.js",
      "caseId": "glass-accessibility:36",
      "clauses": [
        "high-contrast-border-dependency"
      ]
    },
    "disposition": "R",
    "validationStatus": "DONE",
    "runtimeEvidence": probeAudit,
    "fixtures": [],
    "oracles": {
      "before": [
        {
          "runner": "vitest",
          "file": "frontend/src/styles/glass-accessibility.test.js",
          "name": "app-shell.css 玻璃表面可访问性降级（F-05） > contrast 块给玻璃面 --color-border-strong 边界",
          "assertions": [
            "    expect(contrast).toContain('border-color: var(--color-border-strong)')"
          ]
        }
      ],
      "after": [
        {
          "runner": "browser",
          "file": "frontend/scripts/browser-home-reduced-motion.mjs",
          "name": "home-glass-accessibility",
          "fixtures": [
            "frontend/scripts/browser-probe-report.mjs"
          ]
        }
      ]
    },
    "probeIds": [
      "glass-contrast-border-uses-surface"
    ]
  },
  {
    "behaviorId": "ground-height-blend",
    "legacy": {
      "commit": "67fdb2be",
      "testFile": "frontend/src/scene/sceneryMaterials.test.js",
      "caseId": "sceneryMaterials:771",
      "clauses": [
        "height-blend-color"
      ]
    },
    "disposition": "R",
    "validationStatus": "DONE",
    "runtimeEvidence": probeAudit,
    "fixtures": [],
    "oracles": {
      "before": [
        {
          "runner": "vitest",
          "file": "frontend/src/scene/sceneryMaterials.lighting-terrain.test.js",
          "name": "照明与地形材质合同 > 地面分层混合 uniform 类型对齐：uHbSoft 必须 vec4（曾误写 float ⇒ 值 NaN ⇒ 地面取错层色）",
          "assertions": [
            "    expect(gpSrc).toMatch(/uniform vec4 uHbSoft;/)"
          ]
        }
      ],
      "after": [
        {
          "runner": "browser",
          "file": "frontend/scripts/check-scenery-shaders.mjs",
          "name": "ground-height-blend",
          "fixtures": [
            "frontend/scripts/browser-probe-report.mjs",
            "frontend/scripts/shader-check-page.js",
            "frontend/scripts/shader-check-height-blend.js"
          ]
        }
      ]
    },
    "probeIds": [
      "ground-softness-scalar",
      "ground-softness-swapped",
      "ground-normalization-misses-layer",
      "ground-height-blend-disabled",
      "ground-only-first-layer"
    ]
  },
  {
    "behaviorId": "playback-timeline-range",
    "legacy": {
      "commit": "67fdb2be",
      "testFile": "frontend/src/components/PlaybackTimeline.test.js",
      "caseId": "PlaybackTimeline:47",
      "clauses": [
        "range-bounds",
        "touch-scrubbing"
      ]
    },
    "disposition": "R",
    "validationStatus": "DONE",
    "runtimeEvidence": probeAudit,
    "fixtures": [],
    "oracles": {
      "before": [
        {
          "runner": "vitest",
          "file": "frontend/src/components/PlaybackTimeline.test.js",
          "name": "PlaybackTimeline > keeps the range input free of the UA margin so it cannot overflow its container",
          "assertions": [
            "    expect(rule[1]).toMatch(/margin:\\s*0(\\s|;|$)/)",
            "    expect(rule[1]).toContain('width: 100%')",
            "    expect(source).toMatch(/\\.battle-playback\\s+\\.pb-range[\\s\\S]*\\.pb-root\\s+\\.pb-range\\s*\\{[^}]*touch-action:\\s*none/)"
          ]
        }
      ],
      "after": [
        {
          "runner": "browser",
          "file": "frontend/scripts/browser-workspace-interaction.mjs",
          "name": "play-390x844-coarse",
          "fixtures": [
            "frontend/scripts/browser-probe-report.mjs",
            "frontend/scripts/browser-workspace-interaction-probes-a.mjs",
            "frontend/scripts/browser-workspace-interaction-app-auth.mjs"
          ]
        },
        {
          "runner": "browser",
          "file": "frontend/scripts/browser-workspace-interaction.mjs",
          "name": "roster-geometry-390x844-portrait-coarse",
          "fixtures": [
            "frontend/scripts/browser-probe-report.mjs",
            "frontend/scripts/browser-workspace-interaction-probes-a.mjs",
            "frontend/scripts/browser-workspace-interaction-roster.mjs"
          ]
        }
      ]
    },
    "probeIds": [
      "timeline-ua-margin",
      "timeline-narrow-range",
      "timeline-loses-touch-scrubbing"
    ]
  }
];

/** 已有运行/故障注入证据、但未纳入固定探针清单的行为接替（2026-12-08）。 */
export const completedMigrations = [
  {
    caseId: 'BattlePlayback.coordinate:17',
    clauses: ['terrain-relief-marker-anchors'],
    successor: 'frontend/src/composables/usePlaybackProjectionWiring.test.ts + frontend/src/components/BattlePlayback.integration.hud.test.js',
    evidence: '真实宿主浮字锚点跟随浮雕（宿主改平面映射注入 → top 367.57 vs 225.59 变红）；选择点击以回退 ID 8 调用仍选 7，命中框外回退 8；浮雕旁路注入使 3 条用例变红。',
  },
  {
    caseId: 'BattlePlayback.coordinate:29',
    clauses: ['annotation-inverse-projection', 'projected-text-placement'],
    successor: 'frontend/src/composables/usePlaybackProjectionWiring.test.ts',
    evidence: 'semanticPoint 逆投影与 textInputStyle 正向放置运行生产 composable；旁路 reliefUnproject 后两条断言变红。',
  },
  {
    caseId: 'BattlePlayback.integration:1182',
    clauses: ['marker-real-position', 'renderbox-sizing'],
    successor: 'frontend/src/composables/usePlaybackProjectionWiring.test.ts',
    evidence: 'markerStyle 取真实语义位置与 renderBox；把宽度改为 collisionFootprint 注入后宽度断言变红（5.09px vs 10px）。',
  },
  {
    caseId: 'PlaybackVehicleLabel:160',
    clauses: ['label-bar-width-token'],
    successor: 'frontend/scripts/browser-playback-layout.mjs',
    evidence: '真实组件 computed style：HP/reload 同为 64px，token 扰动到 96px 后两轨同步；reload 写死 72px 注入使场景失败。',
  },
  {
    caseId: 'PlayerDetailDrawer:448',
    clauses: ['desktop-header-offset', 'mobile-sheet-layer'],
    successor: 'frontend/scripts/browser-drawer-tables.mjs',
    evidence: '真实宿主 computed style：桌面 top = --header-h + --space-2，手机 backdrop z-index = --z-sheet 且 inset 0；56px 与 z-index 5 注入分别使对应视口失败。',
  },
];
