"""Exercise pre-culling declaration counts with the same Agent imports as inventory.py."""
import unittest

from inventory import declarations


class DeclarationTests(unittest.TestCase):
    def test_definitions_and_links_are_distinct_even_for_hidden_layers(self):
        child = {"type": 4, "layers": [{"layerType": "particles", "simplifiedForces": [{}]}]}
        layer = {"innerEmitter": child, "layerType": "superEmitter", "isDisabled": True,
                 "forces": [{"forceType": "drag", "forceIsActive": False}]}
        scripts = {"a": {"nodes": {
            "one": {"type": "ScenarioEventNode", "node": {"ScenarioEventNode.eventName": "Added"},
                    "connections": {"0": {"target": "two"}}},
            "two": {"type": "ScenarioFunctionNode", "node": {"scenarioFunctionNode.functionName": "Start"}},
        }}}
        counts = declarations({
            "#sceneComponents": {"count": 1, "0": {"ssc.scripts": scripts}},
            "#dataNodes": [
                {"##name": "ParticleEmitterNode", "type": 0, "layers": [layer]},
                {"##name": "ParticleEmitterNode", "clone": True, "reference.id": 12},
                {"##name": "NMaterial", "fxName": "parent", "textures": {"albedo": "value"}},
                {"##name": "NMaterial", "parentMaterialKey": 5, "flags": {"ALPHATEST": 0}},
            ],
        })
        self.assertEqual(counts["dataNodes"], {"ParticleEmitterNode": 2, "NMaterial": 2})
        self.assertEqual(counts["emitters"], {"0": 1, "4": 1})
        self.assertEqual(counts["layers"], {"superEmitter": 1, "particles": 1})
        self.assertEqual(counts["forces"], {"drag": 1})
        self.assertEqual(counts["links"], {"nestedLayers": 1, "disabledLayers": 1, "simplifiedForces": 1,
                                          "emitterClone": 1, "parentMaterials": 1, "scripts": 1, "connections": 1})
        self.assertEqual(counts["scenarioEvents"], {"Added": 1})
        self.assertEqual(counts["scenarioFunctions"], {"Start": 1})
        self.assertEqual(counts["materials"], {"parent": 1})
        self.assertEqual(counts["flags"], {"ALPHATEST": 1})
        self.assertEqual(counts["textures"], {"albedo": 1})


if __name__ == "__main__":
    unittest.main()
