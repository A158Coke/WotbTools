import * as THREE from 'three'
import { shotResultClass } from '../../utils/shotResultClass.js'
import { shellTypeOf } from './armorPlateModel.js'
import { ANNOTATION_COLORS, cssHex } from './shotResultPalette.js'
import type {
    PoseTickSample, ReplayShot, ShellSpec, Vec3,
} from './viewerContracts.js'
import type { TurretRigHandle } from './turretRig.js'

export interface ShotReplayPanelCtx {
    s: ReplayShot
    QP: URLSearchParams
    L: { shotView: string; relativeView: string; worldView: string }
    cx: number
    cy: number
    cz: number
    tPos: Vec3
    tankModel: THREE.Object3D
    armorModel: THREE.Object3D | null
    rig: TurretRigHandle
    jc: {
        setShotRay(origin: THREE.Vector3, target: THREE.Vector3): void
        clearShotRay(): void
        doPenetrationCheck(ndcX: number, ndcY: number): void
    }
    getScene(): THREE.Scene
    getCamera(): THREE.PerspectiveCamera
    getControls(): { target: THREE.Vector3; update(): void }
    currentShot(): boolean
    dbgInfo(id: string, color: string, name: string, text: string): void
    fmt3(x: number, y: number, z: number): string
}

export function autoSelectReplayShell(
    ctx: Pick<ShotReplayPanelCtx, 's' | 'QP'> & {
        getShooterShells(): ShellSpec[]
        setSelectedShell(shell: ShellSpec): void
        getSelectedShell(): ShellSpec | null
        getPenetrationMode(): boolean
        hm: {
            getPrimaryArmorScene(): THREE.Object3D | null
            updatePenetrationUniforms(shell: ShellSpec | null): void
            updateSpacedUniforms(shell: ShellSpec | null): void
            syncHeatOverlay(): void
        }
    },
): void {
    const { s, hm } = ctx;
    window.__worldShellSlot = (typeof s.shell_slot === 'number') ? s.shell_slot : null;
    window.__worldIsHE = !!((s.hit_flags || 0) & 0x1000);
    window.__worldShellId = (typeof s.shell_id === 'number' && s.shell_id) ? s.shell_id : null;
    {
        const sel = document.getElementById('shell-select') as HTMLSelectElement | null;
        let want = -1;
        // 权威优先：shell_id = 服务器命中段里的实际发射弹种（同车多弹种时不可用
        // "第一个 HE 类"代替——FV215b 183 的配置顺序是 [ap, he_premium, he]，
        // HE 类快捷分支会永远选中金币 HE，而银币 HE 发次（如 20261205_2339 对
        // STB-1 那发 21338）被错显为 he_premium 的 220mm/1210dmg）。
        if (window.__worldShellId) {
            // dataLoader 在加载弹表时把同一配置的 shell_global_ids 逐项附到
            // shell.global_id（不同源/长度不一致时为 null）。直接按当前弹表对象匹配，
            // 不再二次解析 scfg 或跨配置扫描，避免把别的炮配置的下标套到当前弹表。
            const gi = (ctx.getShooterShells() || [])
                .findIndex(sh => sh != null && sh.global_id === window.__worldShellId);
            if (gi >= 0) want = gi;
        }
        // 回退：弹种 id 缺失/不在配置表内时，HE 命中按 HE 类/带爆炸半径的弹种选
        if (want < 0 && window.__worldIsHE) {
            want = (ctx.getShooterShells() || []).findIndex(sh =>
                shellTypeOf(sh) === 'he' || (sh && (sh.explosion_radius || 0) > 0));
        }
        if (want < 0 && window.__worldShellId == null) {
            want = window.__worldShellSlot ?? -1;
        }
        const pickedShell = ctx.getShooterShells()[want];
        if (sel && pickedShell && want >= 0 && want < sel.options.length) {
            sel.value = String(want);
            ctx.setSelectedShell(pickedShell);
            if (ctx.getPenetrationMode() || hm.getPrimaryArmorScene()) {
                hm.updatePenetrationUniforms(ctx.getSelectedShell());
                hm.updateSpacedUniforms(ctx.getSelectedShell());
            }
            hm.syncHeatOverlay();
        }
    }
}

export function buildWorldPanelHtml(
    ctx: Pick<ShotReplayPanelCtx, 's'> & {
        shotErrorHtml(): string
        eqBadge(equipment: unknown): string
        shellIdParts(gid: number): { local: number; nation: number } | null
        srQualityIssues(shot: ReplayShot): string[]
        sTS: PoseTickSample[]
    },
): string {
    const { s } = ctx;
    const cls2 = shotResultClass(s) === 'MISS' ? 'MISS'
        : (shotResultClass(s) === 'RICOCHET') ? 'RICO'
        : (shotResultClass(s) === 'PENETRATION') ? 'PEN'
        : (shotResultClass(s) === 'HE BLAST') ? 'HE'
        : (shotResultClass(s) === 'UNVERIFIED') ? 'R4?'
        : (shotResultClass(s) === 'NO PENETRATION') ? 'NOPEN' : 'HIT';
    const qIssues = ctx.srQualityIssues(s);
    const tksW = s.tick_samples || [];
    return ctx.shotErrorHtml() + '<div class="ctrl-row"><b>World View — Shot #' + s.index + '</b></div>' +
        (function() {
            const t4 = s.is_author ? '作者' : (s.shooter_team === 'enemy' ? '敌方' : (s.shooter_team === 'ally' ? '我方' : ''));
            return '<div class="ctrl-row">Shooter: <b style="color:var(--yellow);">' + (s.shooter_name || '—') + '</b>' + (t4 ? ' · ' + t4 : '') + '</div>' +
                '<div class="ctrl-row" style="font-size:10px;">搭载: 射手 ' + ctx.eqBadge(s.shooter_equipment) +
                (s.target_equipment || s.game_hit_result !== undefined ? ' · 目标 ' + ctx.eqBadge(s.target_equipment) : '') + '</div>';
        })() +
        '<div class="ctrl-row">DMG ' + s.damage + ' · ' + cls2 + ' · ' + (s.target_name || '—') + '</div>' +
        (function() {
            if (s.shell_id == null) return '';
            const sp3 = ctx.shellIdParts(s.shell_id);
            if (!sp3) return '';
            return '<div class="ctrl-row" style="font-size:10px;color:var(--blue);">弹种: shell_id=' + s.shell_id +
                ' (局部' + sp3.local + ' · 国家0x' + sp3.nation.toString(16) + ')' +
                (s.shell_kind ? ' · <b>' + s.shell_kind + '</b>' : '') +
                (s.shell && s.shell.penetration ? ' · ' + Math.round(s.shell.penetration) + 'mm/' + Math.round(s.shell.damage || 0) + 'dmg（弹种反解表）' : '') +
                ((s.quality && s.quality.shell_from_broadcast) ? ' · 来源0x07广播' : '') +
                ((s.quality && s.quality.shell_from_terrain) ? ' · 来源0x1b广播' : '') +
                (s.segment ? ' · 装甲组=' + (s.armor_group || '—') : '') + '</div>';
        })() +
        (function() {
            const damaged = typeof s.crit_modules === 'number' ? s.crit_modules >>> 0 : 0;
            const severe = typeof s.destroyed_modules === 'number' ? s.destroyed_modules >>> 0 : 0;
            if (!damaged && !severe) return '';
            return '<div class="ctrl-row" style="font-size:10px;color:var(--yellow);">组件位图: 受损 0x' +
                damaged.toString(16) + ' · 重创 0x' + severe.toString(16) + '</div>';
        })() +
        (s.shooter_aim ? '<div class="ctrl-row" style="font-size:10px;color:var(--muted);">瞄准: 炮塔偏航 ' +
            s.shooter_aim.turret_rel_yaw.toFixed(4) + ' rad' +
            (typeof s.shooter_aim.state_before === 'number'
                ? ' · 状态 ' + s.shooter_aim.state_before.toFixed(3) + '→' +
                  (s.shooter_aim.state_after != null ? s.shooter_aim.state_after.toFixed(3) : '—')
                : '') + '</div>' : '') +
        (s.server_part_index != null ? '<div class="ctrl-row" style="font-size:10px;color:var(--orange);">服务器部件: ' +
            s.server_part_index + '（0=底盘/履带 1=车体 2=炮塔 3=炮管）· 弹着点已按部件约束</div>' : '') +
        (s.target_render ? '<div class="ctrl-row" style="font-size:10px;color:var(--blue);">渲染锚点(游戏画面): 滞后 ' +
            s.target_render.latency.toFixed(3) + 's · 渲染-判定偏差 ' +
            s.target_render.dist_to_judgment.toFixed(2) + 'm</div>' : '') +
        (function() {
            const tlDt = (s.target_render_timeline || []).map(t => t.dt ?? NaN);
            const sTlDt = (s.shooter_render_timeline || []).map(t => t.dt ?? NaN);
            const allDt: number[] = ([] as number[]).concat(
                tksW.filter(t => !t.render).map(t => t.dt ?? NaN),
                ctx.sTS.filter(t => !t.render).map(t => t.dt ?? NaN),
                tlDt, sTlDt
            ).filter((d): d is number => !isNaN(d));
            if (allDt.length < 2) return '';
            const tMin = Math.min(...allDt);
            const tMax = Math.max(...allDt);
            if (tMax - tMin < 0.1) return '';
            return '<div class="ctrl-row" style="margin-top:6px;gap:6px;">'
                + '<span style="font-size:10px;color:var(--scrub);flex:none;">⏱</span>'
                + '<input type="range" id="time-scrub" min="' + (tMin*1000).toFixed(0) + '" max="' + (tMax*1000).toFixed(0) + '" value="0" step="10"'
                + ' style="flex:1;min-width:0;accent-color:var(--scrub);">'
                + '<span id="time-scrub-label" style="font-size:10px;color:var(--scrub);flex:none;min-width:50px;text-align:right;"></span>'
                + '</div>';
        })() +
        (qIssues.length ? '<div class="ctrl-row" style="font-size:10px;color:var(--yellow);">⚠ '
            + qIssues.join(' · ') + '</div>' : '') +
        '<div class="ctrl-row" style="font-size:10px;color:var(--muted);">' +
        '<span style="color:' + cssHex(ANNOTATION_COLORS.launch) + ';">●</span> LaunchPoint <span style="color:' + cssHex(ANNOTATION_COLORS.velocity) + ';">┄</span> 速度向量 ' +
        '<span style="color:' + cssHex(ANNOTATION_COLORS.chord) + ';">—</span> 弹道弦 <span style="color:' + cssHex(ANNOTATION_COLORS.impact) + ';">●</span> 弹着点 ' +
        '<span style="color:' + cssHex(ANNOTATION_COLORS.endpoint) + ';">●</span> 服务器终点 ' +
        '<span style="color:' + cssHex(ANNOTATION_COLORS.breech) + ';">●</span> 炮闩(发射起点) <span style="color:' + cssHex(ANNOTATION_COLORS.deviation) + ';">┄</span> 偏差线</div>' +
        (function() {
            if (!window.__worldSegGroup) return '';
            return '<div class="ctrl-row" style="font-size:10px;color:var(--muted);">' +
                '<span style="color:#ffa500;">◆</span>DecodeShotSegment P1 <span style="color:#22ff88;">◇</span>P2</div>';
        })()
        ;
}

export function installViewSwitch(
    ctx: Pick<ShotReplayPanelCtx, 'QP' | 'L' | 'tankModel' | 'armorModel' | 'getCamera' | 'getControls'> & {
        setWorldOverviewMode(on: boolean): void
    },
): void {
    const { L, tankModel, armorModel, getCamera, getControls } = ctx;
    let impactViewOn = false;
    let savedOverview: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;
    const viewSwitch = document.createElement('div');
    viewSwitch.className = 'armor-shot-view-switch';
    viewSwitch.setAttribute('role', 'group');
    viewSwitch.setAttribute('aria-label', L.shotView);
    const relBtn = document.createElement('button');
    relBtn.id = 'rel-view-toggle';
    relBtn.textContent = L.relativeView;
    relBtn.type = 'button';
    relBtn.className = 'armor-scene-button';
    const worldBtn = document.createElement('button');
    worldBtn.id = 'world-view-toggle';
    worldBtn.textContent = L.worldView;
    worldBtn.type = 'button';
    worldBtn.className = 'armor-scene-button';
    // 弹着点取值优先级：DecodeShotSegment P1（游戏解码）> 弹着点标注 > 几何射线求交。
    function resolveImpactAim(dir: THREE.Vector3): THREE.Vector3 | null {
        const segP1 = window.__worldSegMk?.p1?.position;
        if (segP1) return segP1.clone();
        const mkPos = window.__worldImpactMk?.position;
        if (mkPos) return mkPos.clone();
        if (!armorModel) return null;
        const tickCtx = window.__worldTickCtx;
        if (!tickCtx?.launch) return null;
        const rc = new THREE.Raycaster(tickCtx.launch.clone(), dir);
        rc.far = tickCtx.rayFar;
        const hits = rc.intersectObject(armorModel, true)
            .filter(h => h.object.userData.armorSection !== 'deco');
        return hits.length ? hits[0].point.clone() : null;
    }
    // resnap：已在弹着点视角时再次点击也要重新吸附回射线上（否则按钮成为空操作）。
    // 弹着点视角固定从弹着点沿来向退 15m；弹着点离发射点不足该距离 + 车体
    // 余量时，镜头会落到射手车体内/车后，射手模型挡住弹着点与结果卡
    // （2026-12-06 Vz.55 发，弹道弦仅 7.7m）。这种超近弹默认保留侧向总览机位，
    // 用户仍可手动点「弹着点」强制吸附。
    const IMPACT_CAM_BACK = 15, IMPACT_AUTO_CLEARANCE = 6;
    function impactAimPoint(): THREE.Vector3 | null {
        const tickCtx = window.__worldTickCtx;
        if (!tickCtx?.launch || !tickCtx.lvDir || !tankModel) return null;
        const dir = tickCtx.lvDir.clone().normalize();
        const rel = tankModel.position.clone().sub(tickCtx.launch);
        const proj = Math.max(0, Math.min(tickCtx.rayFar, rel.dot(dir)));
        return resolveImpactAim(dir) ?? tickCtx.launch.clone().addScaledVector(dir, proj);
    }
    function setImpactView(on: boolean, resnap = false): void {
        if (on === impactViewOn && !resnap) return;
        if (on) {
            const tickCtx = window.__worldTickCtx;
            if (!tickCtx?.launch || !tickCtx.lvDir || !tankModel) return;
            if (!impactViewOn) {
                savedOverview = { pos: getCamera().position.clone(), target: getControls().target.clone() };
            }
            const dir = tickCtx.lvDir.clone().normalize();
            const aim = impactAimPoint();
            if (!aim) return;
            getCamera().position.copy(aim.clone().addScaledVector(dir, -IMPACT_CAM_BACK));
            getControls().target.copy(aim);
        } else if (savedOverview) {
            getCamera().position.copy(savedOverview.pos);
            getControls().target.copy(savedOverview.target);
        }
        ctx.setWorldOverviewMode(!on);
        getControls().update();
        impactViewOn = on;
        relBtn.setAttribute('aria-pressed', String(on));
        worldBtn.setAttribute('aria-pressed', String(!on));
    }
    relBtn.setAttribute('aria-pressed', 'false');
    worldBtn.setAttribute('aria-pressed', 'true');
    relBtn.disabled = !window.__shotIsHit || !window.__worldTickCtx?.launch || !window.__worldTickCtx?.lvDir;
    relBtn.onclick = () => setImpactView(true, true);
    worldBtn.onclick = () => setImpactView(false);
    viewSwitch.append(relBtn, worldBtn);
    (document.getElementById('corner-br') || document.body).appendChild(viewSwitch);
    {
        const tickCtx = window.__worldTickCtx;
        let autoImpact = !!window.__shotIsHit && !!tickCtx?.launch && !!tickCtx.lvDir;
        if (autoImpact) {
            const aim = impactAimPoint();
            autoImpact = !!aim && aim.distanceTo(tickCtx!.launch!) > IMPACT_CAM_BACK + IMPACT_AUTO_CLEARANCE;
        }
        setImpactView(autoImpact);
    }
}
