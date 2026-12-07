<script setup>
import { computed, inject, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { Bell, PanelLeftClose, PanelLeftOpen, X } from 'lucide-vue-next'
import { HOF_PENDING_COUNT_KEY } from '../shared/hofPendingCount.js'
import Badge from '../components/Badge.vue'
import { unreadCount } from '../composables/useNotifications.js'
import { NOTIFICATIONS_PANEL_KEY } from '../shared/notifications.js'
import { useAuth } from '../composables/useAuth.js'
import { useBreakpoint } from '../composables/useBreakpoint.js'
import { useSidebar } from '../composables/useSidebar.js'
import { useCreatorAvailability } from '../composables/useCreatorAvailability.js'
import { ADMIN_NAV, defaultView, locationForView, NAV_GROUPS, primaryNavItems, primarySection, viewFromRoute } from './navigation.js'
import { ACCOUNT_ICON, ADMIN_NAV_ICONS, PRIMARY_NAV_ICONS } from './navIcons.js'
import MorePanel from './MorePanel.vue'
import SidebarDataVersion from './SidebarDataVersion.vue'
import BrandMark from '../components/BrandMark.vue'

const props = defineProps({ drawer: { type: Boolean, default: false } })
defineEmits(['close'])
const route = useRoute()
const { isAdmin, isHofAdmin, isTournamentAdmin, isContentAdmin, isAuthenticated, displayName } = useAuth()
const { isExpanded } = useBreakpoint()
const { collapsed, toggle } = useSidebar()

const rail = computed(() => !props.drawer && (!isExpanded.value || collapsed.value))
const activeSection = computed(() => primarySection(viewFromRoute(route)))
const items = primaryNavItems()
const { available: creatorsAvailable, directoryVisible: creatorsVisible } = useCreatorAvailability()
const sectionItems = computed(() => items.filter(item => item.id !== 'more' && (item.id !== 'creators' || creatorsVisible.value)))
const sectionGroups = computed(() => [{ id: 'top', labelKey: null }, ...NAV_GROUPS]
  .map(group => ({ ...group, items: sectionItems.value.filter(item => (item.group ?? 'top') === group.id) }))
  .filter(group => group.items.length))
const moreItem = items.find(item => item.id === 'more')
const adminPermissions = { admin: isAdmin, hofAdmin: isHofAdmin, tournamentAdmin: isTournamentAdmin, contentAdmin: isContentAdmin }
const adminItems = computed(() => ADMIN_NAV.filter(item => adminPermissions[item.role].value && (item.id !== 'creators-config' || creatorsAvailable.value)))
const brandTarget = computed(() => locationForView(defaultView(), route))
const accountLabel = computed(() => (isAuthenticated() && displayName.value) || null)
const showDevEnvironmentNotice = import.meta.env.DEV
const devEnvironmentNoticeKey = import.meta.env.MODE === 'production-remote'
  ? 'environment.productionRemote'
  : 'environment.local'

const pending = inject(HOF_PENDING_COUNT_KEY, null)
const pendingStatus = computed(() => pending?.status.value ?? 'hidden')
const pendingTotal = computed(() => pending?.snapshot.value?.total)
const pendingBadge = computed(() => {
  if (pendingStatus.value === 'loading') return '…'
  if (pendingStatus.value === 'unknown') return '?'
  if (pendingStatus.value !== 'ready' || !pendingTotal.value) return ''
  return pendingTotal.value > 99 ? '99+' : String(pendingTotal.value)
})

const openNotifications = inject(NOTIFICATIONS_PANEL_KEY, null)
const moreOpen = ref(false)
const moreTrigger = ref(null)
const morePanelId = 'app-more-panel'

function to(view) {
  return locationForView(view, route)
}

function linkAttrs(id) {
  const active = activeSection.value === id
  return { class: { 'is-active': active }, 'aria-current': active ? 'page' : undefined }
}
</script>

<template>
  <component :is="drawer ? 'div' : 'aside'" class="app-sidebar" :class="{ 'is-rail': rail, 'is-drawer': drawer }" :data-testid="drawer ? 'nav-drawer-panel' : 'app-sidebar'">
    <div class="sidebar-brand-row">
      <RouterLink class="sidebar-brand" :to="brandTarget" aria-label="WoTBTools">
        <BrandMark class="sidebar-logo" />
        <span v-if="!rail" class="sidebar-brand-name">WoTB<span class="sidebar-brand-accent">Tools</span></span>
      </RouterLink>
      <button v-if="drawer" type="button" class="sidebar-close" :aria-label="$t('nav.closeDrawer')" data-testid="nav-drawer-close" @click="$emit('close')">
        <X :size="20" aria-hidden="true" />
      </button>
    </div>

    <span
      v-if="showDevEnvironmentNotice"
      class="sidebar-dev-notice"
      data-testid="dev-environment-notice"
      role="status"
      :title="$t(devEnvironmentNoticeKey)"
    >{{ $t('environment.label') }}<template v-if="!rail"> · {{ $t(devEnvironmentNoticeKey) }}</template></span>

    <SidebarDataVersion :rail="rail" />

    <nav class="sidebar-nav" :aria-label="$t('nav.primary')">
      <template v-for="group in sectionGroups" :key="group.id">
        <template v-if="group.labelKey">
          <p :id="`sidebar-group-${group.id}`" class="sidebar-group-title" :class="{ 'visually-hidden': rail }">{{ $t(group.labelKey) }}</p>
          <hr v-if="rail" class="sidebar-divider" aria-hidden="true">
        </template>
        <ul class="sidebar-list" :aria-labelledby="group.labelKey ? `sidebar-group-${group.id}` : undefined">
          <li v-for="item in group.items" :key="item.id">
            <RouterLink
              class="sidebar-link"
              v-bind="linkAttrs(item.id)"
              :to="to(item.view)"
              :title="rail ? $t(item.labelKey) : undefined"
              :aria-label="rail && item.shortLabelKey ? `${$t(item.shortLabelKey)}: ${$t(item.labelKey)}` : $t(item.labelKey)"
              :data-testid="`nav-${item.id}`"
            >
              <component :is="PRIMARY_NAV_ICONS[item.id]" :size="24" aria-hidden="true" />
              <span class="sidebar-label">{{ $t(rail ? (item.shortLabelKey || item.labelKey) : item.labelKey) }}</span>
            </RouterLink>
          </li>
        </ul>
      </template>

      <template v-if="adminItems.length">
        <p id="sidebar-admin-title" class="sidebar-group-title" :class="{ 'visually-hidden': rail }">{{ $t('more.sections.admin') }}</p>
        <hr v-if="rail" class="sidebar-divider" aria-hidden="true">
        <ul class="sidebar-list" aria-labelledby="sidebar-admin-title">
          <li v-for="item in adminItems" :key="item.id">
            <RouterLink
              class="sidebar-link"
              v-bind="linkAttrs(item.id)"
              :to="to(item.view)"
              :title="rail ? $t(item.labelKey) : undefined"
              :aria-label="item.id === 'hof-admin' && pendingStatus !== 'hidden'
                ? $t(pendingStatus === 'ready' ? 'hofAdmin.pendingCount.navKnown' : 'hofAdmin.pendingCount.navUnknown', { name: $t(item.labelKey), total: pendingStatus === 'ready' ? pendingTotal : undefined }) : undefined"
              :data-testid="`nav-${item.id}`"
            >
              <span v-if="rail && item.id === 'hof-admin'" class="hof-admin-icon" :class="{ 'has-count': !!pendingBadge }" aria-hidden="true">
                <component :is="ADMIN_NAV_ICONS[item.id]" :size="24" />
                <Badge v-if="pendingBadge" :text="pendingBadge" :tone="pendingStatus === 'ready' ? 'info' : 'neutral'"
                  class="hof-pending-badge" data-testid="hof-pending-badge" aria-hidden="true" />
              </span>
              <component :is="ADMIN_NAV_ICONS[item.id]" v-else :size="24" aria-hidden="true" />
              <span class="sidebar-label">{{ $t(item.labelKey) }}</span>
              <Badge v-if="!rail && item.id === 'hof-admin' && pendingBadge" :text="pendingBadge" :tone="pendingStatus === 'ready' ? 'info' : 'neutral'"
                class="hof-pending-badge" data-testid="hof-pending-badge" aria-hidden="true" />
            </RouterLink>
          </li>
        </ul>
      </template>
    </nav>

    <div class="sidebar-footer">
      <RouterLink
        v-if="drawer"
        class="sidebar-link"
        v-bind="linkAttrs('more')"
        :to="to('more')"
        data-testid="nav-more"
      >
        <component :is="PRIMARY_NAV_ICONS.more" :size="24" aria-hidden="true" />
        <span class="sidebar-label">{{ $t(moreItem.labelKey) }}</span>
      </RouterLink>
      <button
        v-else
        ref="moreTrigger"
        type="button"
        class="sidebar-link"
        :class="{ 'is-active': activeSection === 'more', 'is-open': moreOpen }"
        :aria-current="activeSection === 'more' ? 'page' : undefined"
        :aria-expanded="moreOpen ? 'true' : 'false'"
        :aria-controls="morePanelId"
        :title="rail ? $t(moreItem.labelKey) : undefined"
        data-testid="nav-more"
        @click="moreOpen = !moreOpen"
      >
        <component :is="PRIMARY_NAV_ICONS.more" :size="24" aria-hidden="true" />
        <span class="sidebar-label">{{ $t(moreItem.labelKey) }}</span>
      </button>

      <button
        v-if="openNotifications && !drawer"
        type="button"
        class="sidebar-link"
        :title="rail ? $t('notifications.title') : undefined"
        :aria-label="unreadCount ? $t('notifications.bellUnread', { count: unreadCount }) : $t('notifications.title')"
        data-testid="nav-notifications"
        @click="openNotifications($event.currentTarget)"
      >
        <span class="sidebar-bell"><Bell :size="24" aria-hidden="true" /><span v-if="unreadCount" class="sidebar-bell-count" aria-hidden="true">{{ unreadCount > 9 ? '9+' : unreadCount }}</span></span>
        <span class="sidebar-label">{{ $t('notifications.title') }}</span>
      </button>

      <RouterLink
        class="sidebar-link"
        v-bind="linkAttrs('account')"
        :to="to('profile')"
        :title="rail ? (accountLabel ?? $t('app.login')) : undefined"
        data-testid="nav-account"
      >
        <component :is="ACCOUNT_ICON" :size="24" aria-hidden="true" />
        <span class="sidebar-label sidebar-account-label">{{ accountLabel ?? $t('app.login') }}</span>
      </RouterLink>

      <button
        v-if="isExpanded"
        type="button"
        class="sidebar-link sidebar-collapse"
        :aria-label="collapsed ? $t('nav.expandSidebar') : $t('nav.collapseSidebar')"
        :title="collapsed ? $t('nav.expandSidebar') : $t('nav.collapseSidebar')"
        data-testid="sidebar-collapse"
        @click="toggle"
      >
        <component :is="collapsed ? PanelLeftOpen : PanelLeftClose" :size="20" aria-hidden="true" />
        <span v-if="!rail" class="sidebar-label" aria-hidden="true">{{ $t('nav.collapseSidebar') }}</span>
      </button>
    </div>

    <MorePanel v-if="!drawer" :id="morePanelId" :open="moreOpen" :anchor="moreTrigger" @close="moreOpen = false" />
  </component>
</template>

<style scoped>
.app-sidebar {
  position: fixed;
  inset-block: 0;
  inset-inline-start: 0;
  z-index: var(--z-header);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  width: var(--sidebar-w);
  padding: calc(var(--space-3) + env(safe-area-inset-top)) var(--space-3) calc(var(--space-3) + env(safe-area-inset-bottom));
  padding-inline-start: calc(var(--space-3) + env(safe-area-inset-left));
  overflow: hidden;
  border-inline-end: 1px solid var(--color-border-subtle);
  background: var(--color-surface-1);
}

.app-sidebar > :not(.sidebar-nav) { flex: none; }

.app-sidebar.is-drawer {
  position: static;
  width: 100%;
  height: 100%;
  max-block-size: 100%;
  padding: var(--space-2) var(--space-3) var(--space-3);
  border-inline-end: 0;
  background: transparent;
}

.sidebar-brand-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.is-rail .sidebar-brand-row { justify-content: center; }

.sidebar-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  min-width: var(--hit-min-comfortable);
  min-height: var(--hit-min-comfortable);
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
}
.sidebar-close:focus-visible { outline: var(--focus-outline); outline-offset: calc(var(--focus-outline-offset) * -1); }

.is-drawer .sidebar-footer { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }

.sidebar-brand {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--control-h-lg);
  padding-inline: var(--space-2);
  color: var(--color-text-primary);
  text-decoration: none;
}

.is-rail .sidebar-brand { justify-content: center; padding-inline: 0; }
.sidebar-logo { flex: none; height: 28px; }
.is-rail .sidebar-logo { height: 24px; }
.sidebar-brand-name { font: var(--type-h3); font-weight: 700; white-space: nowrap; }
.sidebar-brand-accent { color: var(--color-accent-text); }

.sidebar-dev-notice {
  flex: none;
  padding: var(--space-1) var(--space-2);
  overflow: hidden;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-sm);
  color: var(--color-text-tertiary);
  font: var(--type-caption);
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-nav {
  flex: 1 1 auto;
  min-block-size: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding-block-end: var(--space-1);
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  /* 全页只保留窗口一个可见滚动条；导航超高时仅中间导航区独立滚动，底栏常驻可见 */
  scrollbar-width: none;
}
.sidebar-list { display: flex; flex-direction: column; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }

.sidebar-group-title {
  margin: var(--space-2) 0 0;
  padding-inline: var(--space-3);
  color: var(--color-text-tertiary);
  font: var(--type-caption);
  font-weight: 600;
}

.sidebar-divider {
  width: 100%;
  margin: var(--space-2) 0;
  border: 0;
  border-top: 1px solid var(--color-border-subtle);
}

.sidebar-footer {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding-top: var(--space-2);
  border-top: 1px solid var(--color-border-subtle);
}

.sidebar-link {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: var(--control-h-md);
  padding: var(--space-1) var(--space-3);
  border: 0;
  border-inline-start: var(--space-1) solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-secondary);
  font: var(--type-body);
  font-weight: 600;
  text-align: start;
  text-decoration: none;
  cursor: pointer;
  user-select: none;
  transition: background-color var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard);
}

.sidebar-link > svg { flex: none; }
.hof-pending-badge { flex: none; margin-inline-start: auto; }
.hof-admin-icon { display: grid; place-items: center; grid-template-columns: minmax(0, 1fr); inline-size: 100%; min-inline-size: 0; }
.hof-admin-icon.has-count { grid-template-columns: minmax(0, 1fr) max-content; }
.hof-admin-icon > svg { max-inline-size: 100%; }
.hof-admin-icon.has-count > svg { justify-self: end; }
.hof-admin-icon .hof-pending-badge {
  align-self: start;
  margin: 0;
  padding-inline: 0;
  min-inline-size: var(--space-4);
  justify-content: center;
}
.sidebar-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.sidebar-link.is-active {
  background: color-mix(in oklab, var(--color-accent) 12%, var(--color-surface-1));
  border-inline-start-color: var(--color-accent);
  color: var(--color-accent-text);
}

.sidebar-link.is-open { background: var(--color-surface-2); color: var(--color-text-primary); }

.sidebar-link:focus-visible,
.sidebar-brand:focus-visible { outline: var(--focus-outline); outline-offset: calc(var(--focus-outline-offset) * -1); }

.is-rail .sidebar-divider { margin-block: 0; }
.app-sidebar.is-rail { padding-inline: var(--space-1); padding-inline-start: calc(var(--space-1) + env(safe-area-inset-left)); }

.is-rail .sidebar-link {
  flex-direction: column;
  justify-content: center;
  gap: var(--space-1);
  min-height: var(--control-h-lg);
  padding: var(--space-2) 0;
  font: var(--type-caption);
  font-weight: 600;
  text-align: center;
}

.is-rail .sidebar-label {
  display: -webkit-box;
  max-width: 100%;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  white-space: normal;
  overflow-wrap: anywhere;
}

.is-rail .sidebar-link { border-inline-start: 0; }

.sidebar-collapse { color: var(--color-text-tertiary); }
.sidebar-bell { position: relative; display: inline-flex; flex: none; }
.sidebar-bell-count {
  position: absolute;
  inset-block-start: calc(var(--space-1) * -1);
  inset-inline-end: calc(var(--space-2) * -1);
  min-inline-size: var(--space-4);
  padding: 0 var(--space-1);
  border-radius: var(--radius-full);
  corner-shape: round;
  background: var(--color-accent);
  color: var(--color-on-accent);
  font: var(--type-caption);
  font-weight: 700;
  line-height: var(--space-4);
  text-align: center;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

@media (hover: hover) {
  .sidebar-close:hover { background: var(--color-surface-2); color: var(--color-text-primary); }
  .sidebar-link:not(.is-active):hover { background: var(--color-surface-2); color: var(--color-text-primary); }
}

.sidebar-link:not(.is-active):active { background: var(--color-surface-3); color: var(--color-text-primary); }
.sidebar-link.is-active:active { background: color-mix(in oklab, var(--color-accent) 20%, var(--color-surface-1)); }
.sidebar-close:active { background: var(--color-surface-3); color: var(--color-text-primary); }
</style>
