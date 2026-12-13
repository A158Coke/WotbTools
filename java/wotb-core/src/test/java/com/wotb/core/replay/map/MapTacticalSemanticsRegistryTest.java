package com.wotb.core.replay.map;

import org.junit.jupiter.api.Test;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.InputStream;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class MapTacticalSemanticsRegistryTest {

    private final MapTacticalSemanticsRegistry registry = MapTacticalSemanticsRegistry.load();

    @Test
    void riftPhysicalSidesAreReviewedCanonicalMetadata() throws Exception {
        final Resource[] resources = new PathMatchingResourcePatternResolver()
                .getResources("classpath:/map-semantics/35_rift_rt.semantic.json");
        assertEquals(1, resources.length);
        try (InputStream in = resources[0].getInputStream()) {
            final JsonNode root = JsonMapper.builder().build().readTree(in);
            assertEquals("A is north/top; 1 is west/left", root.path("analysisGrid").path("orientation").asString());
            assertEquals("SOUTH", root.path("spawnSemantics").path("TEAM_1").path("physicalSide").asString());
            assertEquals("NORTH", root.path("spawnSemantics").path("TEAM_2").path("physicalSide").asString());
            assertTrue(registry.semanticsFor("rift").hasSemantics(), "新增可选字段不破坏既有读取者");
        }
    }

    @Test
    void reviewedMapsDeclareComplementaryPhysicalSides() throws Exception {
        final Resource[] resources = new PathMatchingResourcePatternResolver()
                .getResources("classpath:/map-semantics/*.semantic.json");
        assertEquals(34, resources.length);
        for (final Resource resource : resources) {
            try (InputStream in = resource.getInputStream()) {
                final JsonNode root = JsonMapper.builder().build().readTree(in);
                final String team1 = root.path("spawnSemantics").path("TEAM_1").path("physicalSide").asString();
                final String team2 = root.path("spawnSemantics").path("TEAM_2").path("physicalSide").asString();
                final String pair = team1 + "/" + team2;
                if ("27_picada".equals(root.path("mapId").asString())) {
                    assertFalse(root.path("spawnSemantics").path("TEAM_1").has("physicalSide"));
                    assertFalse(root.path("spawnSemantics").path("TEAM_2").has("physicalSide"));
                } else if ("23_karieri_kr".equals(root.path("mapId").asString())) {
                    assertEquals("WEST/EAST", pair);
                } else {
                    assertTrue("NORTH/SOUTH".equals(pair) || "SOUTH/NORTH".equals(pair), resource.getFilename() + " " + pair);
                }
            }
        }
    }

    @Test
    void desertTrainResolvesFromSemanticizerData() {
        final MapTacticalSemantics semantics = registry.semanticsFor("desert_train");
        assertTrue(semantics.hasSemantics());
        assertTrue(semantics.areas().containsKey("HARD_COVER_ZONE_01"));
        assertFalse(semantics.areas().get("HARD_COVER_ZONE_01").favors().isEmpty());
        assertTrue(semantics.areas().get("HARD_COVER_ZONE_01").gridRegions()
                .contains("GRID_REGION_3"));
        assertTrue(semantics.areas().get("LINEAR_CORRIDOR_01").gridRegions()
                .contains("GRID_REGION_5"));
    }

    @Test
    void verifiedSourceAndAreaConfidenceArePreserved() {
        final MapTacticalSemantics semantics = registry.semanticsFor("desert_train");
        assertTrue(semantics.verified(), "用户已逐图人工核验（33 张 verified=true）");
        assertEquals("CLIENT_RESOURCE_DERIVED", semantics.source());
        assertEquals("Desert Sands", semantics.displayName());
        final MapTacticalSemantics.AreaConfidence confidence =
                semantics.areas().get("HARD_COVER_ZONE_01").confidence();
        assertEquals("EXACT_CLIENT_DATA", confidence.geometry());
        assertEquals("EXACT_CLIENT_DATA", confidence.objectPositions());
        assertEquals("NAME_HEURISTIC", confidence.objectCategories());
        assertEquals("GRID_RULE_DERIVED", confidence.areaBoundary());
        assertEquals("RULE_DERIVED_CANDIDATE", confidence.favorsAndRisks());
    }

    @Test
    void onlyPicadaAwaitsHumanVerification() throws Exception {
        final Resource[] resources = new PathMatchingResourcePatternResolver()
                .getResources("classpath:/map-semantics/*.semantic.json");
        int verifiedCount = 0;
        int unverifiedCount = 0;
        for (final Resource resource : resources) {
            try (InputStream in = resource.getInputStream()) {
                final JsonNode root = JsonMapper.builder().build().readTree(in);
                if (root.path("verified").asBoolean(false)) {
                    verifiedCount++;
                } else {
                    assertEquals("27_picada", root.path("mapId").asString());
                    assertTrue(root.path("verified").isBoolean());
                    unverifiedCount++;
                }
            }
        }
        assertEquals(34, resources.length, "语义数据文件数");
        assertEquals(33, verifiedCount, "33 张地图均应由用户人工核验 verified=true");
        assertEquals(1, unverifiedCount);
        assertTrue(registry.semanticsFor("picada").hasSemantics());
        assertFalse(registry.semanticsFor("picada").verified());
    }

    @Test
    void mapIdItselfAndTokenBoundaryAliasBothResolve() {
        assertTrue(registry.semanticsFor("02_desert_train_dt").hasSemantics());
        assertTrue(registry.semanticsFor("desert_train").hasSemantics());
        assertFalse(registry.semanticsFor("train").hasSemantics());
        assertFalse(registry.semanticsFor("02").hasSemantics());
    }

    @Test
    void relationshipsAndSpawnSemanticsAreMapped() {
        final MapTacticalSemantics semantics = registry.semanticsFor("desert_train");
        final List<MapTacticalSemantics.TacticalRelationship> relationships =
                semantics.relationships();
        assertTrue(relationships.stream().anyMatch(rel ->
                rel.from().equals("ELEVATED_TERRAIN_02")
                        && rel.type().equals("ADJACENT_TO")
                        && rel.to().equals("VEGETATED_TERRAIN_02")
                        && rel.reason().contains("相邻")
                        && rel.confidence().equals("EXACT_GRID_TOPOLOGY")));
        assertTrue(relationships.stream().anyMatch(rel ->
                rel.from().equals("ELEVATED_TERRAIN_02")
                        && rel.type().equals("HIGHER_THAN")
                        && rel.to().equals("VEGETATED_TERRAIN_02")));
        final List<String> controlPointTos = relationships.stream()
                .filter(rel -> rel.type().equals("CONTAINS_CONTROL_POINT"))
                .map(MapTacticalSemantics.TacticalRelationship::to)
                .toList();
        final List<String> strategicPointTos = relationships.stream()
                .filter(rel -> rel.type().equals("CONTAINS_STRATEGIC_POINT"))
                .map(MapTacticalSemantics.TacticalRelationship::to)
                .toList();
        assertTrue(controlPointTos.contains("Control1"));
        assertTrue(strategicPointTos.contains("1.sc2"));
        assertFalse(controlPointTos.contains("1.sc2"));
        assertFalse(strategicPointTos.contains("Control1"));
        assertTrue(relationships.stream().allMatch(rel ->
                !rel.reason().isBlank() && !rel.confidence().isBlank()));
        final MapTacticalSemantics.SpawnSemantics team1 = semantics.spawnSemantics().get("TEAM_1");
        assertTrue(team1.areas().contains("MIXED_TERRAIN_04"));
        assertEquals("EXACT_SCENE_DATA", team1.status());
    }

    @Test
    void battleMapsWithSemanticizerDataResolve() {
        for (final String code : List.of(
                "desert_train", "erlenberg", "himmelsdorf", "canyon", "lagoon",
                "canal", "faust", "milbase", "port", "savanna")) {
            assertTrue(registry.semanticsFor(code).hasSemantics(), code + " should resolve");
        }
    }

    @Test
    void mapsWithoutSemanticDataReturnUnknown() {
        assertFalse(registry.semanticsFor("not_a_real_map").hasSemantics());
        assertFalse(registry.semanticsFor(null).hasSemantics());
        assertFalse(registry.semanticsFor("").hasSemantics());
    }

    @Test
    void boundedTokenAliasesSkipShortSingleTokens() {
        assertEquals(List.of(
                        "02_desert", "desert_train", "train_dt",
                        "02_desert_train", "desert_train_dt",
                        "02_desert_train_dt"),
                MapTacticalSemanticsRegistry.boundedTokenAliases("02_desert_train_dt"));
    }
}
