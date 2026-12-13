import * as THREE from 'three'
import { poseFromYPR } from '../glbRig.js'
import type { TankData, Vec3 } from './viewerContracts.js'
import { modelPartNumber, requireModelConfig, selectModelPart } from '../modelPartConfig.js'

export { poseFromYPR }

export function poseShooterTurretGun(sModel: THREE.Object3D | null, sd: TankData | null,
    turretAbsYaw: number | null | undefined, lv: Vec3 | null | undefined,
    hullYawS: number, hullPitchS: number, hullRollS: number,
    gunPitchRad: number | null, turretRelOverride: number | null,
    cfgIdx: number | null | undefined): void {
    if (!sModel || !sd) return;
    const turrets: THREE.Object3D[] = [];
    const gunGroups = new Map<number, THREE.Object3D[]>();
    sModel.traverse(function(n: THREE.Object3D) {
        const nm = n.name || '';
        const gm = nm.match(/^gun_(\d+)/);
        const tm = nm.match(/^turret_(\d+)$/);
        if (gm) {
            const g = parseInt(gm[1], 10);
            const group = gunGroups.get(g);
            if (group) group.push(n); else gunGroups.set(g, [n]);
        } else if (tm) turrets.push(n);
    });
    turrets.sort(function(a, b) {
        const ai = parseInt((a.name.match(/\d+/) || ['0'])[0], 10);
        const bi = parseInt((b.name.match(/\d+/) || ['0'])[0], 10);
        return ai - bi;
    });
    const gKeys = Array.from(gunGroups.keys()).sort(function(a, b) { return a - b; });
    const selCfg = requireModelConfig(sd.configs, cfgIdx, sd.tank_id);
    const turretNode = selectModelPart(turrets, selCfg, "turret", "visual", sd.tank_id, node => modelPartNumber(node.name));
    const gunKey = selectModelPart(gKeys, selCfg, "gun", "visual", sd.tank_id, Number);
    const gunNodes = gunKey === undefined ? [] : gunGroups.get(gunKey) ?? [];
    turrets.forEach(node => { node.visible = node === turretNode; });
    gunGroups.forEach((group, key) => group.forEach(node => { node.visible = key === gunKey; }));
    const mo = sd.model_origins;
    if (!(mo && mo.track && mo.turret)) throw new Error("tank " + sd.tank_id + ": missing shooter model origins");
    const cfg = selCfg;
    const tP: number[] = [mo.track[0]+mo.turret[0], mo.track[1]+mo.turret[1], mo.track[2]+mo.turret[2]];
    let gP: number[] = tP.slice();
    if (cfg && cfg.gun_origin) gP = [tP[0]+cfg.gun_origin[0], tP[1]+cfg.gun_origin[1], tP[2]+cfg.gun_origin[2]];
    const tr = (turretRelOverride != null) ? turretRelOverride : ((turretAbsYaw ?? 0) - hullYawS);
    let gr = 0;
    if (gunPitchRad != null) {
        gr = gunPitchRad;
    } else if (lv) {
        const qH = poseFromYPR(hullYawS, hullPitchS || 0, hullRollS || 0);
        const llv = Math.hypot(lv[0], lv[1], lv[2]);
        if (llv > 0.1) {
            const lvB = new THREE.Vector3(lv[0], lv[1], lv[2]).applyQuaternion(qH.clone().invert());
            const cT = Math.cos(tr), sT = Math.sin(tr);
            const lvT = new THREE.Vector3(
                lvB.x*cT + lvB.y*sT, -lvB.x*sT + lvB.y*cT, lvB.z);
            gr = Math.atan2(lvT.z, lvT.y);
        }
    }
    let turretRot = new THREE.Matrix4().makeRotationZ(tr);
    const itr = sd.initial_turret_rotation;
    if (itr) {
        turretRot = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(
            -THREE.MathUtils.degToRad(itr.pitch), -THREE.MathUtils.degToRad(itr.roll),
            tr - THREE.MathUtils.degToRad(itr.yaw), 'XYZ'));
    }
    const mT = new THREE.Matrix4().makeTranslation(tP[0], tP[1], tP[2]).multiply(turretRot)
        .multiply(new THREE.Matrix4().makeTranslation(-tP[0], -tP[1], -tP[2]));
    const mG = mT.clone().multiply(new THREE.Matrix4().makeTranslation(gP[0], gP[1], gP[2]))
        .multiply(new THREE.Matrix4().makeRotationX(gr))
        .multiply(new THREE.Matrix4().makeTranslation(-gP[0], -gP[1], -gP[2]));
    function applyPose(node: THREE.Object3D, pose: THREE.Matrix4): void {
        if (!node.userData.__poseBaked) {
            node.updateMatrix();
            node.userData.__poseBaked = node.matrix.clone();
            node.matrixAutoUpdate = false;
        }
        node.matrix.copy(pose.clone().multiply(node.userData.__poseBaked));
    }
    if (turretNode) applyPose(turretNode, mT);
    for (const gn of gunNodes) applyPose(gn, mG);
    sModel.updateMatrixWorld(true);
    console.log('[world] shooter turret/gun posed: turretRel=' +
        (-((turretAbsYaw ?? 0) - hullYawS) * 180 / Math.PI).toFixed(1) + '° gunPitch=' +
        (gr * 180 / Math.PI).toFixed(1) + '° gunNodes=' + gunNodes.length);
}
