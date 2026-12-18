import json
import unittest
from pathlib import Path

import backend
import relay


class Contract(unittest.TestCase):
    def test_measurement(self):
        a, b, c = (x * 64 for x in "abc")
        reports = {"R1": dict(own=a, ids=[a,b,c], routes=[[0,1],[1,2]],
                              peers={b:[12,16]}, ts=123)}
        graph = relay.combine(reports, {"R1": {"id":a[:16]}})
        summary = backend.summarize(backend.prepare(graph))
        self.assertEqual((summary["edges"],summary["measured"]), (2,1))
        self.assertEqual(summary["quantiles"]["0.5"],14)
        self.assertIsNone(graph["edges"][1]["ms"])
        graph["edges"][1]["ms"] = 0
        with self.assertRaises(ValueError):
            backend.prepare(graph)

    def test_dashboards(self):
        paths = list(Path(__file__).resolve().parents[1].glob("*/*.json"))
        self.assertEqual(len(paths), 3)
        for path in paths:
            self.assertTrue(json.loads(path.read_bytes())["panels"])
