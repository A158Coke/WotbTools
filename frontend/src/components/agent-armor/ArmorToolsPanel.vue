<template>
<section id="corner-tl" class="armor-vehicle-card">
    <div class="armor-vehicle-heading">
        <slot name="back" />
        <div id="info-panel" style="display:none;">
            <h1 id="tank-name">{{ $t('armor.loading') }}</h1>
            <div class="armor-vehicle-meta">
                <div class="stat"><span class="label">{{ $t('armor.tier') }}</span><span class="value" id="tank-tier"></span></div>
                <div class="stat"><span class="label">{{ $t('armor.type') }}</span><span class="value" id="tank-type"></span></div>
                <div class="stat"><span class="label">{{ $t('armor.nation') }}</span><span class="value" id="tank-nation"></span></div>
            </div>
        </div>
    </div>
    <slot name="posture" />
</section>
</template>
