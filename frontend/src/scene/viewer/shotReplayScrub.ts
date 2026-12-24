import type * as THREE from 'three'
import { poseFromYPR } from '../glbRig.js'
import { interpTick, lerpTl } from './shotReplayInterp.js'
import { poseShooterTurretGun } from './shotReplayPose.js'
import { raycastImpact } from './shotReplaySeg.js'
import type { ShotReplayPanelCtx } from './shotReplayPanel.js'
import type { PoseTickSample, ReplayShot } from './viewerContracts.js'

type TimeSlider = HTMLInputElement & { __penTimer?: ReturnType<typeof setTimeout> | null }
type Samples = readonly PoseTickSample[]

function targetTicks(s: ReplayShot) {
    const ticks = s.tick_samples ?? []
    const render = ticks.find(t => t.render)
    // Exclude the synthetic tick at impact. The older fallback poses are
    // target-relative, unlike the absolute render timeline.
    const raw = ticks.filter(t => !t.render && t.dt != null && t.dt < -0.025)
    if (render) raw.push(render)
    return raw.sort((a, b) => (a.dt ?? 0) - (b.dt ?? 0))
}

function sampling(render: Samples | null | undefined, fallback: Samples) {
    const recorded = render && render.length > 1 ? render : null
    const first = recorded?.[0].dt ?? 0
    const last = recorded?.at(-1)?.dt ?? 0
    return (dt: number) => ({
        pose: interpTick(recorded ?? fallback, dt),
        recorded: recorded !== null,
        visible: !recorded || (dt >= first - .001 && dt <= last + .001),
    })
}

type Sample = ReturnType<ReturnType<typeof sampling>>

function place(model: THREE.Object3D, pose: PoseTickSample, ctx: ShotReplayPanelCtx, relative = false) {
    const { cx, cy, cz, tPos } = ctx
    const [x, y, z] = pose.pos
    model.position.set(x + (relative ? tPos[0] : 0) - cx, y + (relative ? tPos[1] : 0) - cy,
        z + (relative ? tPos[2] : 0) - cz)
    model.quaternion.copy(poseFromYPR(pose.yaw, pose.pitch, pose.roll))
    model.updateMatrixWorld(true)
}

function updateTarget(ctx: ShotReplayPanelCtx, sample: Sample, dt: number) {
    const { tankModel, armorModel, s } = ctx
    if (sample.pose && tankModel) {
        place(tankModel, sample.pose, ctx, !sample.recorded)
        tankModel.visible = sample.visible
        if (armorModel) {
            armorModel.position.copy(tankModel.position)
            armorModel.quaternion.copy(tankModel.quaternion)
            armorModel.updateMatrixWorld(true)
            armorModel.visible = sample.visible
        }
    }
    const yaw = lerpTl(s.target_turret_timeline, dt, true)
    if (yaw == null) return
    const degrees = -yaw * 180 / Math.PI
    const pitch = lerpTl(s.target_gun_timeline, dt)
    ctx.rig.updateTurretGun(((degrees + 180) % 360 + 360) % 360 - 180,
        pitch == null ? window.__fireGunDegT ?? 0 : pitch * 180 / Math.PI)
}

function updateShooter(ctx: ShotReplayPanelCtx, { pose, visible }: Sample, dt: number) {
    const model = window.__shooterModel
    if (!pose || !model) return
    model.visible = visible
    place(model, pose, ctx)
    if (!window.__shooterData) return
    const { s } = ctx
    const relative = lerpTl(s.shooter_turret_timeline, dt, true) ?? 0
    const pitch = s.quality?.gun_pitch_degraded?.includes('shooter') ? null : lerpTl(s.shooter_gun_timeline, dt)
    poseShooterTurretGun(model, window.__shooterData, pose.yaw - relative, s.launch_velocity,
        pose.yaw, pose.pitch ?? 0, pose.roll, pitch, -relative, s.shooter_config_idx)
}

function showImpact(ctx: ShotReplayPanelCtx, visible: boolean) {
    const { s, cx, cy, cz, armorModel, dbgInfo, fmt3 } = ctx
    const marker = window.__worldImpactMk, world = window.__worldTickCtx
    if (!marker || !armorModel || !world?.lvDir) return
    marker.visible = false
    const segment = window.__worldSegMk?.p1
    if (!segment && !world.launch) return
    const { point, part } = segment ? { point: segment.position, part: s.server_part_index }
        : raycastImpact(armorModel, world.launch!, world.lvDir, world.rayFar, s.server_part_index)
    if (!point) {
        dbgInfo('dbg-impact', '#ff2222', '弹着点', '（射线无交点）')
        return
    }
    marker.position.copy(point)
    marker.visible = visible && !!window.__debugOn
    if (marker.visible) {
        dbgInfo('dbg-impact', '#ff2222', '弹着点', fmt3(point.x + cx, point.y + cy, point.z + cz)
            + (segment ? ' · DecodeShotSegment P1' : '') + (part != null ? ' · 部件P' + part : ''))
    }
}

function updateMarkers(ctx: ShotReplayPanelCtx, target: boolean, shooter: boolean) {
    window.__updateMuzzleMarker?.()
    window.__updateAnchorMarkers?.()
    if (window.__victimAnchor) window.__victimAnchor.mk.visible = target && !!window.__debugOn
    const mounts = [window.__shooterAnchor?.mk, window.__shooterMuzzleMk, window.__shooterMuzzleLine]
    for (const mount of mounts) if (mount) mount.visible = shooter && !!window.__debugOn
    if (window.__worldSegMk && ctx.armorModel) {
        ctx.armorModel.updateWorldMatrix(true, false)
        window.__worldSegMk.update(target)
    }
    showImpact(ctx, target)
}

function scheduleJudgment(slider: TimeSlider, ctx: ShotReplayPanelCtx, current: () => boolean) {
    const world = window.__worldTickCtx
    if (!world?.lvDir || !window.__worldPenMode || !ctx.armorModel) return
    const timer = setTimeout(() => {
        if (slider.__penTimer !== timer) return
        slider.__penTimer = null
        if (!current() || !window.__worldPenMode || !world.launch || !world.lvDir) return
        const { jc } = ctx
        jc.setShotRay(world.launch.clone(), world.launch.clone().addScaledVector(world.lvDir, world.rayFar))
        try { jc.doPenetrationCheck(0, 0) } finally { jc.clearShotRay() }
    }, 100)
    slider.__penTimer = timer
}

export function installTimeScrubHandler(ctx: ShotReplayPanelCtx): (() => void) | undefined {
    const slider = document.getElementById('time-scrub') as TimeSlider | null
    if (!slider) return
    const { s } = ctx
    const targetAt = sampling(s.target_render_timeline, targetTicks(s))
    const shooterAt = sampling(s.shooter_render_timeline, (s.shooter_tick_samples ?? []).filter(t => !t.render))
    const world = window.__worldTickCtx
    let moved = false
    const current = () => ctx.currentShot() && window.__worldTickCtx === world
        && document.getElementById('time-scrub') === slider && slider.oninput === scrub
    const scrub = () => {
        if (!current()) return
        if (slider.__penTimer != null) {
            clearTimeout(slider.__penTimer)
            slider.__penTimer = null
        }
        const dt = Number.parseInt(slider.value, 10) / 1000
        if (!Number.isFinite(dt)) return
        moved = true
        const label = document.getElementById('time-scrub-label')
        if (label) label.textContent = (dt >= 0 ? '+' : '') + dt.toFixed(2) + 's'
        const target = targetAt(dt), shooter = shooterAt(dt)
        updateTarget(ctx, target, dt)
        updateShooter(ctx, shooter, dt)
        updateMarkers(ctx, target.visible, shooter.visible)
        if (target.visible) scheduleJudgment(slider, ctx, current)
    }
    slider.oninput = scrub
    // A user can finish scrubbing before the shooter's GLB arrives.
    return () => { if (moved) scrub() }
}
