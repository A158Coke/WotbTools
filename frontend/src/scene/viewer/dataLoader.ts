import * as THREE from 'three'
import { armorObserver } from '../../testing/scenarios/armorObserver.js'
import { fetchTankData, fetchShells, fetchTankEncyclopedia } from '../agentData.js'
import { normalizeTankCache } from '../../utils/tankopediaQuery.js'
import { romanLevel } from '../../utils/tierFormat.js'
import { armorTankSetupQuery, TOP_ARMOR_CONFIG } from '../../shared/armorTankSetupQuery.js'
import type { ArmorTankSide } from '../../shared/armorTankSetupQuery.js'
import { shellTypeOf } from './armorPlateModel.js'
import { applyArmorConfigVisible as applyArmorPrefixVisibility } from './armorPlateModel.js'
import { disposeHitMarker } from './overlayStroke.js'
import type { TankArmorConfig } from './armorPlateModel.js'
import type { ModelLifecycleHandle } from './modelLifecycle.js'
import type { TurretRigHandle } from './turretRig.js'
import type { CollisionViewHandle } from './collisionView.js'
import type { ShellSpec, TankConfig, TankData } from './viewerContracts.js'

export interface LoadReportState {
    state: 'loading' | 'ready' | 'error'
    progress?: number | null
    message?: string
    contextLost?: boolean
}

export interface ShooterTankData extends TankData {
    configs?: ShooterTankConfig[]
    shells?: ShellSpec[]
    caliber?: number
}
export interface ShooterTankConfig extends TankConfig {
    shells?: ShellSpec[]
    caliber?: number
}

// 把配置的 shell_global_ids 逐项附到已加载弹表对象上：只有长度与弹表一致
// （同源、同序）时才可信；否则全部置 null，让消费方回退，而不是把别的炮配置
// 的 ID/下标套到当前弹表上。
export function withShellGlobalIds(
    shells: ShellSpec[],
    gids: Array<number | null> | null | undefined,
    caliber: number | null,
): ShellSpec[] {
    const ids = (gids && gids.length === shells.length)
        ? gids.map(v => (typeof v === 'number' ? v : null))
        : null;
    return shells.map((s, i) => {
        const base = (s && s.caliber == null && Number.isFinite(caliber) && caliber! > 0)
            ? Object.assign({}, s, { caliber })
            : s;
        return Object.assign({}, base, { global_id: ids ? ids[i] : null });
    });
}

export interface PendingShooterConfig {
    tankId: number | null
    index: number
}

export interface TankListEntry {
    id: number | string
    name?: string
    [key: string]: unknown
}

export interface DataLoaderHeatmapHandle {
    rebuildHeatmapScenes(): void
    getPrimaryArmorScene(): THREE.Scene | null
    disposePenetrationResources(): void
    syncHeatOverlay(): void
    updatePenetrationUniforms(shell: ShellSpec): void
    updateSpacedUniforms(shell: ShellSpec): void
}

export interface DataLoaderJudgmentHandle {
    bumpPenSeq(): void
    clearLastClickNdc(): void
    doPenetrationCheck(ndcX: number, ndcY: number): void
    setShotRay(origin: THREE.Vector3, target: THREE.Vector3): void
    clearShotRay(): void
    resolveShotCaliber(): number
}

export interface DataLoaderTrajectoryHandle {
    tidyTrajectory(): void
}

export interface DataLoaderDeps {
    ml: ModelLifecycleHandle
    rig: TurretRigHandle
    hmRef: () => DataLoaderHeatmapHandle
    tcRef: () => DataLoaderTrajectoryHandle
    jcRef: () => DataLoaderJudgmentHandle
    cvsRef: () => CollisionViewHandle
    targetLoadGen: { get: () => number; bump: () => number }
    loadGen: { get: () => number; bump: () => number }
    isDestroyed: () => boolean
    isContextLost: () => boolean
    getTankData: () => TankData
    setTankData: (data: TankData) => void
    getSelectedShell: () => ShellSpec | null
    setSelectedShell: (shell: ShellSpec | null) => void
    reportLoad: (state: LoadReportState) => void
    loadFailed: (phase: string, message: string) => string
    errorMessage: (error: unknown) => string
    rerunAuthoritativeShotCheck: () => unknown
    requestedShellIndex: () => number
    QP: URLSearchParams
    getUrlApplied: () => boolean
    setUrlApplied: (v: boolean) => void
    getTurretDeg: () => number
    getGunDeg: () => number
    eqsRef: () => { shellOptionText(shell: ShellSpec | null): string }
    getPenetrationMode: () => boolean
    getCurrentConfig: () => TankArmorConfig | null
    getUpgradeOptions: (side: 'target' | 'shooter') => { upgrade?: unknown; abilities?: unknown }
    L: {
        type: (value: string) => string
        nation: (value: string) => string
        shellUnavailable: string
        [key: string]: unknown
    }
    getFxScene: () => THREE.Scene
    onTankList?: (list: TankListEntry[]) => void
    onTankSelection?: (selection: { shooter: number | null; target: number | null; changedSide?: ArmorTankSide }) => void
    getCollisionMode: () => boolean
    clearShotState?: () => void
}

export interface DataLoaderHandle {
    updateInfoPanel(): void
    loadTarget(tid: number | string): Promise<boolean>
    cancelTarget(): void
    loadShooter(tid: number | string): Promise<void>
    selectTank(mode: 'shooter' | 'target' | string, id: number | string): boolean
    canPick(): boolean
    populateTankLists(initTargetId: number | null, initShooterId: number | null): Promise<void>
    updateTankLabels(): void
    applyConfig(idx: number): void
    setupConfigSelect(): void
    populateShellSelector(shells: ShellSpec[], requestedIndex?: number): void
    setShellUiVisible(visible: boolean): void
    setConfigUiVisible(visible: boolean): void
    bumpShooterLoadGen(): number
    markInitDone(): void
    setPendingShooterConfig(v: PendingShooterConfig | null): void
    isInitDone(): boolean
    getCurrentTargetId(): number | null
    getCurrentShooterId(): number | null
    getCurrentConfigIdx(): number
    getShooterConfigIdx(): number | null
    isShooterLoading(): boolean
    getTanksList(): TankListEntry[]
    getPendingShooterConfig(): PendingShooterConfig | null
    getShooterShells(): ShellSpec[]
    setShooterData(d: ShooterTankData | null): void
    getShooterData(): ShooterTankData | null
    getShooterCaliber(): number | null
    isConfigUiHidden(): boolean
    isShellUiHidden(): boolean
}

export function createDataLoader(deps: DataLoaderDeps): DataLoaderHandle {
    const {
        ml, rig, hmRef, tcRef, jcRef, cvsRef,
        targetLoadGen, loadGen,
        isDestroyed, isContextLost,
        getTankData, setTankData, getSelectedShell, setSelectedShell,
        reportLoad, loadFailed, errorMessage,
        rerunAuthoritativeShotCheck: rerunAuthoritativeShotCheckFn,
        requestedShellIndex, L, QP, getFxScene,
        onTankList, onTankSelection,
        getUrlApplied, setUrlApplied, getTurretDeg, getGunDeg, eqsRef, getPenetrationMode,
        getUpgradeOptions,
        clearShotState,
    } = deps

        let targetRequest: AbortController | undefined;
        let initDone = false;
        let shooterLoadGen = 0;
        let shooterLoading = false;
        let pendingShooterConfig: PendingShooterConfig | null = null;
        let tanksList: TankListEntry[] = [];
        let currentShooterId: number | null = null;
        let currentTargetId: number | null = null;
        let currentConfigIdx = 0;
        let shooterConfigIdx: number | null = null;
        let shooterShells: ShellSpec[] = [], shooterCaliber: number | null = null;
        let shooterData: ShooterTankData | null = null;
        let configUiHidden = false;
        let shellUiHidden = false;

function updateInfoPanel(): void {
            document.getElementById('tank-name')!.textContent = getTankData().name || '?';
            document.getElementById('tank-tier')!.textContent = romanLevel(getTankData().tier) || '?';
            document.getElementById('tank-type')!.textContent = getTankData().type ? L.type(getTankData().type!) : '?';
            document.getElementById('tank-nation')!.textContent = getTankData().nation ? L.nation(getTankData().nation!) : '?';
            document.getElementById('info-panel')!.style.display = 'block';
        }

function cancelTarget(): void {
            targetRequest?.abort();
            ml.cancelModels();
        }

async function loadTarget(tid: number | string, useTopConfig = false): Promise<boolean> {
            if (isDestroyed() || isContextLost()) return false;
            const q = new URLSearchParams(location.search);
            const pinnedTank = q.get('tank');
            const differentTank = pinnedTank !== null && Number(pinnedTank) !== Number(tid);
            const isReplay = !!QP.get('shot');
            const rawConfig = useTopConfig ? (isReplay ? TOP_ARMOR_CONFIG : null)
                : !isReplay && differentTank ? null : q.get('config');
            const gen = targetLoadGen.bump();
            loadGen.bump();
            cancelTarget();
            targetRequest = new AbortController();
            const { signal } = targetRequest;
            jcRef().bumpPenSeq();
            setUrlApplied(false);
            tcRef().tidyTrajectory();
            jcRef().clearLastClickNdc();
            clearShotState?.();
            reportLoad({ state: 'loading', progress: null });
            const request = fetchTankData(tid, getUpgradeOptions('target'), signal);
            if (import.meta.env.MODE === 'windows-testing') armorObserver?.target(Number(tid), signal, request);
            const nextTankData = await request.catch((error: unknown) => {
                if (!signal.aborted && !isDestroyed() && gen === targetLoadGen.get()) throw error;
                return null;
            });
            if (signal.aborted || isDestroyed() || gen !== targetLoadGen.get()) return false;
            setTankData(nextTankData);
            cvsRef().resolveArmorStateDecl(tid);
            const configs = getTankData().configs || [];
            const defaultCfg = configs.length - 1;
            const wantCfg = rawConfig === TOP_ARMOR_CONFIG ? defaultCfg
                : rawConfig == null || rawConfig.trim() === "" ? NaN : Number(rawConfig);
            if (!configs.length || (rawConfig !== null && !(Number.isSafeInteger(wantCfg) && wantCfg >= 0 && wantCfg < configs.length))) {
                throw new Error("tank " + tid + ": invalid viewer configuration " + (rawConfig ?? "(missing)") + " (" + configs.length + " available)");
            }
            if (isReplay && rawConfig === null && configs.length !== 1) {
                throw new Error("tank " + tid + ": replay target configuration is unresolved");
            }
            currentConfigIdx = rawConfig === null ? defaultCfg : wantCfg;
            setupConfigSelect();
            updateInfoPanel();
            ml.loadModels();
            return true;
        }

function setShellUiVisible(visible: boolean): void {
            shellUiHidden = !visible;
            const el = document.getElementById('shell-selector');
            if (el) el.style.display = (!shellUiHidden && shooterShells && shooterShells.length) ? 'block' : 'none';
        }

function setConfigUiVisible(visible: boolean): void {
            configUiHidden = !visible;
            const row = document.getElementById('config-row');
            if (row) row.style.display = configUiHidden ? 'none' : '';
        }

function setupConfigSelect(): void {
            const sel = document.getElementById('config-select') as HTMLSelectElement | null;
            const row = document.getElementById('config-row');
            const cfgs = getTankData() && getTankData().configs ? getTankData().configs! : [];
            if (!sel || !row) return;
            if (cfgs.length <= 1) { row.style.display = 'none'; return; }
            row.style.display = configUiHidden ? 'none' : 'flex';
            sel.innerHTML = '';
            cfgs.forEach((c: TankConfig, i: number) => {
                const o = document.createElement('option');
                o.value = String(i);
                o.textContent = c.label! + (c.turret_name && c.turret_name !== c.label ? ' (' + c.turret_name + ')' : '');
                sel.appendChild(o);
            });
            sel.value = String(currentConfigIdx);
        }

function applyConfig(idx: number): void {
            const cfg = getTankData().configs?.[idx];
            if (!Number.isSafeInteger(idx) || idx < 0 || !cfg) throw new Error("tank " + getTankData().tank_id + ": invalid configuration " + idx);
            if (cfg.model_mapping_error) throw new Error(cfg.model_mapping_error);

            rig.collectConfigNodes(ml.models.tankModel);
            rig.applyConfigVisible(ml.models.tankModel, cfg);
            if (ml.models.armorModel) applyArmorPrefixVisibility(ml.models.armorModel, cfg, rig.collectArmorPrefixes(), getTankData().tank_id);
            currentConfigIdx = idx;
            (document.getElementById("config-select") as HTMLSelectElement).value = String(idx);
            ml.retagSpacedSections();
            ml.refreshConfigArmorThickness();
            rig.alignArmorModules();
            rig.invalidatePoseCaches();
            rig.collectTurretGunNodes();
            rig.collectArmorNodes();
            rig.updateTurretGun(getTurretDeg(), getGunDeg());


            cvsRef().applyArmorStateToModel();
            cvsRef().applyCategoryFilters();
            const cfgCard = document.getElementById('click-info');
            if (cfgCard) cfgCard.style.display = 'none';
            cvsRef().setHighlightedArmorNode(null);
            if (!QP.get('shot')) {
                jcRef().bumpPenSeq();
                tcRef().tidyTrajectory();
                disposeHitMarker(getFxScene());
                jcRef().clearLastClickNdc();
                clearShotState?.();
            } else {
                rerunAuthoritativeShotCheckFn();
            }
            if (deps.getCollisionMode() && !deps.getPenetrationMode() && ml.models.armorModel) cvsRef().applyArmorViewStyle(true);
            if (deps.getPenetrationMode() && ml.models.armorModel) hmRef().rebuildHeatmapScenes();
            else if (hmRef().getPrimaryArmorScene()) { hmRef().disposePenetrationResources(); hmRef().syncHeatOverlay(); }
            if (import.meta.env.MODE === 'windows-testing') armorObserver?.applied();
        }

function populateShellSelector(shells: ShellSpec[], requestedIndex = 0): void {
            const sel = document.getElementById('shell-select') as HTMLSelectElement;
            sel.innerHTML = '';
            shells.forEach((s: ShellSpec, i: number) => {
                const opt = document.createElement('option');
                opt.value = String(i);
                opt.textContent = eqsRef().shellOptionText(s);
                sel.appendChild(opt);
            });
            const index = Number.isInteger(requestedIndex) && requestedIndex >= 0 && requestedIndex < shells.length
                ? requestedIndex : 0;
            sel.value = String(index);
            setSelectedShell(shells[index] || null);
            document.getElementById('shell-selector')!.style.display = (!shellUiHidden && shells.length > 0) ? 'block' : 'none';
        }

async function loadShooter(tid: number | string, shellIndex?: number, refreshShot = false): Promise<void> {
            if (isDestroyed() || isContextLost()) return;
            const gen = ++shooterLoadGen;
            shooterLoading = true;
            shooterConfigIdx = null;
            setSelectedShell(null);
            jcRef().bumpPenSeq();
            if (!QP.get('shot')) {
                tcRef().tidyTrajectory();
                disposeHitMarker(getFxScene());
                jcRef().clearLastClickNdc();
                clearShotState?.();
            }
            try {
                const data = await fetchTankData(tid, getUpgradeOptions('shooter'));
                if (isDestroyed()) return;
                if (gen !== shooterLoadGen) return;
                shooterData = data;
                if (pendingShooterConfig) {
                    if (pendingShooterConfig.tankId === tid && pendingShooterConfig.tankId === currentShooterId) {
                        QP.set('scfg', String(pendingShooterConfig.index));
                        QP.delete('shell');
                        pendingShooterConfig = null;
                    } else if (pendingShooterConfig.tankId !== currentShooterId) {
                        pendingShooterConfig = null;
                    }
                }
                const scfgRaw = QP.get('scfg');
                const cfgArr = shooterData!.configs || [];
                const defaultIdx = cfgArr.length - 1;
                const scfgWanted = scfgRaw === TOP_ARMOR_CONFIG ? defaultIdx
                    : scfgRaw == null || scfgRaw.trim() === '' ? NaN : Number(scfgRaw);
                if (scfgRaw !== null && (!Number.isSafeInteger(scfgWanted) || scfgWanted < 0 || !cfgArr[scfgWanted])) {
                    throw new Error("tank " + tid + ": invalid shooter configuration " + scfgRaw);
                }
                if (QP.get("shot") && scfgRaw === null && cfgArr.length !== 1) {
                    throw new Error("tank " + tid + ": replay shooter configuration is unresolved");
                }
                const configIdx = scfgRaw === null ? defaultIdx : scfgWanted;
                const scfgCfg = cfgArr[configIdx];
                let shells: ShellSpec[] | null = null, caliber: number | null = null;
                let shellIds: Array<number | null> | null = null;
                if (scfgCfg && (scfgCfg.shells || []).length) {
                    shells = scfgCfg.shells || [];
                    const gids = scfgCfg.shell_global_ids || null;
                    shellIds = (gids && gids.length === shells.length) ? gids : null;
                    caliber = (Number.isFinite(scfgCfg.caliber) && scfgCfg.caliber! > 0)
                        ? scfgCfg.caliber! : null;
                }
                if (!shells || shells.length === 0) {
                    if (scfgCfg) throw new Error("tank " + tid + ": no shells for shooter configuration " + scfgCfg.id);
                    shells = shooterData!.shells || [];
                    shellIds = null;
                    caliber = (Number.isFinite(shooterData!.caliber) && shooterData!.caliber! > 0)
                        ? shooterData!.caliber! : null;
                }
                if (!shells || shells.length === 0) {
                    const data = await fetchShells(tid, getUpgradeOptions('shooter'));
                    if (isDestroyed()) return;
                    if (gen !== shooterLoadGen) return;
                    if (Array.isArray(data)) {
                        shells = data;
                    } else {
                        shells = data.shells || [];
                        caliber = (Number.isFinite(data.caliber) && data.caliber > 0) ? data.caliber : null;
                    }
                    shellIds = null;
                }
                if (!shells) shells = [];
                shooterShells = withShellGlobalIds(shells, shellIds, caliber);
                shooterCaliber = caliber;
                populateShellSelector(shooterShells, shellIndex ?? requestedShellIndex());
                const loadedShell = getSelectedShell();
                const loadedShellType = loadedShell ? shellTypeOf(loadedShell) : null;
                if (!loadedShell || !loadedShellType
                    || !Number.isFinite(loadedShell.penetration) || !((loadedShell.damage ?? 0) > 0)
                    || !(jcRef().resolveShotCaliber() > 0)) {
                    setSelectedShell(null);
                    throw new Error(L.shellUnavailable);
                }
                if (getPenetrationMode() || hmRef().getPrimaryArmorScene()) {
                    const sh = getSelectedShell() || null;
                    if (sh) { hmRef().updatePenetrationUniforms(sh); hmRef().updateSpacedUniforms(sh); }
                }
                hmRef().syncHeatOverlay();
                shooterConfigIdx = scfgCfg ? configIdx : null;
                shooterLoading = false;
                if (refreshShot && getUrlApplied()) {
                    setUrlApplied(false);
                    ml.loadModels();
                    return;
                }
                const wc = window.__worldTickCtx;
                if (getUrlApplied() && wc?.launch && wc.lvDir && window.__worldPenMode) {
                    jcRef().setShotRay(wc.launch.clone(), wc.launch.clone().addScaledVector(wc.lvDir, wc.rayFar));
                    jcRef().doPenetrationCheck(0, 0);
                    jcRef().clearShotRay();
                }
            } catch (error) {
                if (!isDestroyed() && gen === shooterLoadGen) {
                    setSelectedShell(null);
                    throw error;
                }
            } finally {
                if (gen === shooterLoadGen) shooterLoading = false;
            }
        }

function updateTankLabels(): void {
            (document.getElementById('shooter-select') as HTMLButtonElement).disabled = !initDone;
            (document.getElementById('target-select') as HTMLButtonElement).disabled = !initDone;
            document.getElementById('tank-selection-status')!.hidden = initDone;
        }

function selectTank(mode: 'shooter' | 'target' | string, id: number | string): boolean {
            if (!initDone || (mode !== 'shooter' && mode !== 'target')) return false;
            id = parseInt(String(id), 10);
            if (!Number.isFinite(id)) return false;
            const previousId = mode === 'shooter' ? currentShooterId : currentTargetId;
            const changedSide = id === previousId ? undefined : mode;
            const replayOverride = !!(changedSide && QP.get('shot'));
            if (changedSide) {
                const { clear, config, upgrade } = armorTankSetupQuery[changedSide];
                for (const key of clear) QP.delete(key);
                QP.set(upgrade, 'top');
                if (replayOverride) QP.set(config, TOP_ARMOR_CONFIG);
                if (changedSide === 'shooter') {
                    pendingShooterConfig = null;
                    if (replayOverride) QP.set('shooter', String(id));
                }
            }
            if (mode === 'shooter') {
                currentShooterId = id;
                updateTankLabels();
                loadShooter(id, changedSide ? 0 : undefined, replayOverride).catch((e) => {
                    if (currentShooterId === id) reportLoad({ state: 'error', message: loadFailed('shell data', errorMessage(e)) });
                });
            } else {
                currentTargetId = id;
                updateTankLabels();
                const target = loadTarget(id, !!changedSide);
                const generation = targetLoadGen.get();
                target.catch((e) => {
                    if (!isDestroyed() && generation === targetLoadGen.get()) {
                        reportLoad({ state: 'error', message: loadFailed('tank data', errorMessage(e)) });
                    }
                });
            }
            onTankSelection?.({ shooter: currentShooterId, target: currentTargetId, changedSide });
            return true;
        }

    function canPick(): boolean {
            return initDone;
        }

async function populateTankLists(initTargetId: number | null, initShooterId: number | null): Promise<void> {
            const list = normalizeTankCache(await fetchTankEncyclopedia());
            if (isDestroyed()) return;
            tanksList = list;
            currentShooterId = initShooterId || initTargetId;
            currentTargetId = initTargetId;
            updateTankLabels();
            onTankList?.(list);
            onTankSelection?.({ shooter: currentShooterId, target: currentTargetId });
        }
    return {
        updateInfoPanel, loadTarget, cancelTarget, loadShooter, selectTank, canPick, populateTankLists,
        updateTankLabels, applyConfig, setupConfigSelect, populateShellSelector,
        setShellUiVisible, setConfigUiVisible,
        bumpShooterLoadGen: () => { shooterLoadGen++; return shooterLoadGen; },
        markInitDone: () => { initDone = true; },
        setPendingShooterConfig: (v) => { pendingShooterConfig = v; },
        isInitDone: () => initDone,
        getCurrentTargetId: () => currentTargetId,
        getCurrentShooterId: () => currentShooterId,
        getCurrentConfigIdx: () => currentConfigIdx,
        getShooterConfigIdx: () => shooterConfigIdx,
        isShooterLoading: () => shooterLoading,
        getTanksList: () => tanksList,
        getPendingShooterConfig: () => pendingShooterConfig,
        getShooterShells: () => shooterShells,
        setShooterData: (d) => { shooterData = d; },
        getShooterData: () => shooterData,
        getShooterCaliber: () => shooterCaliber,
        isConfigUiHidden: () => configUiHidden,
        isShellUiHidden: () => shellUiHidden,
    };
}
