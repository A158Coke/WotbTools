import { plateThickness } from '../viewer/armorPlateModel.js'
import type { Mesh } from 'three'
import { thicknessToColor as thicknessColor } from '../viewer/armorThicknessPalette.js'
import type { TankHost as Host } from './sceneHost.js'
import { bindHost } from '../hostBind.js'
import { requireTankResource } from './sceneHost.js'
import { byId } from './domById.ts'
import { equalizerEligible } from '../../utils/equalizer.js'

function equalizerArmorMul(S: Host) {
            if (!S.equalizeMode) return 1;
            const value = S.tankData?.equalizer?.armor;
            return (typeof value === 'number' && Number.isFinite(value) && value > 0) ? value : 1;
        }

function getPlateThickness(S: Host, section: string, plateId: string | number) {
            const base = plateThickness(requireTankResource(S.tankData, 'tankData'), S.currentConfig(), section, plateId);
            if (!base) return base;
            return base * equalizerArmorMul(S);
        }

function retagArmorThickness(S: Host) {
            const armorModel = S.ml?.models?.armorModel;
            if (armorModel) {
                armorModel.traverse(function(node) {
                    const mesh = node as Mesh;
                    if (!mesh.isMesh) return;
                    const section = mesh.userData.armorSectionOrig as string | undefined;
                    if (section !== 'hull' && section !== 'turret' && section !== 'gun') return;
                    const plateId = mesh.userData.armorPlateId as string | number | undefined;
                    if (plateId == null || plateId === '') return;
                    mesh.userData.armorThickness = S.getPlateThickness(section, plateId);
                });
                S.ml.retagSpacedSections(armorModel);
            }
            for (const node of S.ml?.getModuleMeshes?.() ?? []) {
                const section = node.userData.armorSection as string | undefined;
                if (section !== 'chassis' && section !== 'gunBarrel') continue;
                const plateId = node.userData.armorPlateId as string | number | undefined;
                if (plateId == null || plateId === '') continue;
                node.userData.armorThickness = S.getPlateThickness(section, plateId);
            }
        }

function setEqualizer(S: Host, on: boolean) {
            const next = !!on;
            if (S.equalizeMode === next) return;
            S.equalizeMode = next;
            if (!S.ml?.models?.armorModel) return;
            retagArmorThickness(S);
            if (S.collisionMode) S.cvs.applyArmorViewStyle(true);
            S.hm.rebuildHeatmapScenes();
            S.refreshEquipmentEffects();
        }

function equalizerAvailable(S: Host): boolean | null {
            // 只要受击方（当前展示坦克）参与模式即可切换。十级车没有 CSV 行但参与，
            // 系数按 1；射击方数据常因换车短暂为空，不能据此把常驻开关隐藏/清掉。
            if (!S.tankData) return null;
            return equalizerEligible(S.tankData);
        }

function equalizerHasBonus(S: Host): boolean | null {
            if (!S.tankData) return null;
            return !!S.tankData.equalizer;
        }

function thicknessToColor(_S: Host, t: number | null | undefined) {
            return thicknessColor(t);
        }

function hookRcClickRecorder(S: Host) {
            if (S.rcClickHooked || !S.renderer || !S.renderer.domElement) return;
            S.rcClickHooked = true;
            S.renderer.domElement.addEventListener('mouseup', function(e: MouseEvent) {
                if (e.button === 0) S.rcLastClick = { x: e.clientX, y: e.clientY };
            }, { signal: S.controlEvents.signal });
        }

function setArmorFilterRowVisible(_S: Host, visible: boolean) {
            const row = document.getElementById('armor-filters');
            if (row) row.hidden = !visible;
        }

function setResultLegendVisible(S: Host, visible: boolean) {
            const legend = document.getElementById('armor-result-legend');
            if (legend) legend.hidden = !visible || !S.penetrationMode;
        }

export function syncModelButton(S: Host) {
            const button = document.getElementById('armor-model-btn');
            if (!button) return;
            const active = !S.penetrationMode && !S.collisionMode;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
            S.setResultLegendVisible(S.penetrationMode);
        }

function setPenetrationMode(S: Host, on: boolean) {
            S.penetrationMode = on;
            S.appearance.show();
            if (on && S.collisionMode) {
                S.collisionMode = false;
                const cb = byId('collision-btn');
                cb.classList.remove('active');
                cb.setAttribute('aria-pressed', 'false');
                S.cvs.resetArmorFilters();
                S.setArmorFilterRowVisible(false);
                S.setResultLegendVisible(true);
                S.cvs.setHighlightedArmorNode(null);
                S.cvs.applyArmorViewStyle(false);
            }
            const button = byId('penetration-btn');
            button.classList.toggle('active', on);
            button.setAttribute('aria-pressed', String(on));
            syncModelButton(S);
            byId('click-info').style.display = 'none';
            S.hm.applyPenetrationMode(on);
            S.hm.refreshPenetrationResolution();
        }

export function bindTankArmor(host: () => Host) {
  return {
    getPlateThickness: bindHost(host, getPlateThickness),
    thicknessToColor: bindHost(host, thicknessToColor),
    setEqualizer: bindHost(host, setEqualizer),
    equalizerAvailable: bindHost(host, equalizerAvailable),
    equalizerHasBonus: bindHost(host, equalizerHasBonus),
    hookRcClickRecorder: bindHost(host, hookRcClickRecorder),
    setArmorFilterRowVisible: bindHost(host, setArmorFilterRowVisible),
    setResultLegendVisible: bindHost(host, setResultLegendVisible),
    setPenetrationMode: bindHost(host, setPenetrationMode),
  }
}

export function initTankArmor(S: Host) {
        
        S.rcLastClick = null;
        S.rcClickHooked = false;
        
                
        
        
                        
                        
                
                
        byId('penetration-btn').addEventListener('click', function() {
            if (!S.penetrationMode) S.setPenetrationMode(true);
        }, { signal: S.controlEvents.signal });



        
        
        
        
        
        
        
        if (S.QP.has('eqcal')) S.eqs.equipmentOverride.calibrated = S.QP.get('eqcal') === '1';
        if (S.QP.has('eqenh')) S.eqs.equipmentOverride.enhanced = S.QP.get('eqenh') === '1';
        if (S.QP.has('eqpitch')) S.eqs.equipmentOverride.pitch = S.QP.get('eqpitch') === '1';
        S.equalizeMode = S.QP.get('equalize') === '1';
        S.ARMOR_DEBUG = import.meta.env.DEV && S.QP.get('armordebug') === '1';
}
