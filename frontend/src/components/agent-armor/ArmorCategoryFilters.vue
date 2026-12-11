<script setup lang="ts">
import primaryArmorImage from '../../assets/armor-filters/primary.webp'
import spacedArmorImage from '../../assets/armor-filters/spaced.webp'
import externalModulesImage from '../../assets/armor-filters/external.webp'

const armorFilters = [
  { id: 'filter-primary', label: 'armor.filter_primary', image: primaryArmorImage },
  { id: 'filter-spaced', label: 'armor.filter_spaced', image: spacedArmorImage },
  { id: 'filter-external', label: 'armor.filter_external', image: externalModulesImage },
]
</script>

<template>
  <div id="armor-filters" class="armor-filters" hidden>
    <button v-for="filter in armorFilters" :id="filter.id" :key="filter.id" type="button" class="active" aria-pressed="true"
        :aria-label="$t(filter.label)" :title="$t(filter.label)">
        <img :src="filter.image" alt="" width="96" height="72" draggable="false">
    </button>
  </div>
</template>
