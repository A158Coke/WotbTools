"""Summarize fresh Maven verification reports in the isolated Business API checkout."""
import json
from pathlib import Path
import xml.etree.ElementTree as ET

modules = {}
gaps = []
failures = []
skipped = []
fields = ("tests", "failures", "errors", "skipped")


def required_report(path, root_tag):
    if not path.is_file():
        gaps.append(f"Missing {path.as_posix()}")
        return None
    try:
        root = ET.parse(path).getroot()
        if root.tag != root_tag:
            raise ValueError(f"Expected {root_tag}")
        return root
    except (ET.ParseError, OSError, ValueError, LookupError) as error:
        gaps.append(f"Invalid {path.as_posix()}: {error}")
        return None


def read_suite(report, totals):
    suite = ET.parse(report).getroot()
    if suite.tag != "testsuite" or not suite.get("name"):
        raise ValueError("Expected a named testsuite")
    for prop in suite.findall("properties/property"):
        if prop.get("name") in ("basedir", "user.dir") and Path(prop.attrib["value"]).resolve() != report.parents[2].resolve():
            raise ValueError("Report points to another checkout or module")
    counts = {key: int(suite.attrib[key]) for key in fields}
    cases = suite.findall("testcase")
    actual = dict(tests=len(cases), failures=0, errors=0, skipped=0)
    if counts["failures"] or counts["errors"]:
        failures.append(str(report))
    for case in cases:
        name = case.attrib["classname"] + "#" + case.attrib["name"]
        for tag, key in (("failure", "failures"), ("error", "errors"), ("skipped", "skipped")):
            reason = case.find(tag)
            if reason is None:
                continue
            actual[key] += 1
            if tag != "skipped":
                failures.append(name)
                continue
            message = (reason.get("message") or reason.text or "unknown")[:500]
            skipped.append({"test": name, "reason": message})
            gaps.append(f"Check Docker, fixtures or skip condition for {name}: {message}")
    # Surefire 3.5 merges Jupiter and ArchUnit cases into one XML file but
    # reports only the last engine's size in tests. Never discard earlier cases.
    full = suite.attrib["name"]
    classes = {c.get("classname") for c in cases}
    if 0 < counts["tests"] < actual["tests"] and classes == {full, full.split(".")[-1]} and len(classes) == 2:
        counts["tests"] = actual["tests"]
    if actual != counts:
        raise ValueError("Inconsistent test counts")
    for key in fields:
        totals[key] += actual[key]
    if actual["tests"] > actual["skipped"]:
        totals["suites"].append(suite.attrib["name"])


for module in ("wotb-core", "wotb-web"):
    target = Path("java", module, "target")
    data = dict.fromkeys(fields, 0)
    data["suites"] = []
    modules[module] = data
    folder = target / "surefire-reports"
    for text in folder.glob("*.txt"):
        if not (folder / f"TEST-{text.stem}.xml").is_file():
            gaps.append(f"Missing XML for {text.name}")
    for xml in sorted(folder.glob("TEST-*.xml")):
        try:
            read_suite(xml, data)
        except (ET.ParseError, OSError, KeyError, ValueError) as error:
            gaps.append(f"Invalid {xml}: {error}")
    if not data["suites"]:
        gaps.append(f"No executed Surefire tests for {module}.")
    # The Maven plugin remains responsible for the severity threshold.
    data["spotbugsXml"] = required_report(target / "spotbugsXml.xml", "BugCollection") is not None

invoker = Path("java/target/invoker-reports/BUILD-lombok-ban.xml")
result = None
job = required_report(invoker, "build-job")
if job is not None:
    if job.get("project") != "lombok-ban/pom.xml":
        gaps.append(f"Unexpected project in {invoker.as_posix()}")
    else:
        result = job.get("result")
        if result != "success":
            gaps.append(f"Check the Lombok fixture result in {invoker.as_posix()}")
print(json.dumps(dict(modules=modules, lombokInvoker=result, skipped=skipped, failures=failures, gaps=gaps)))
