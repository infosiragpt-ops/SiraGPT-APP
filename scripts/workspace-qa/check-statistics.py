"""Independent local cross-checks for the Studio's statistical calculations.

Run with python3 -I -B scripts/workspace-qa/check-statistics.py. Only generated
values are used. This does not execute an SPSS program or require a server.
"""
import json
import os
from pathlib import Path
import random
import subprocess
import tempfile

import numpy as np
from scipy import stats
from scipy.stats.contingency import association

ROOT = Path(__file__).resolve().parents[2]
SAMPLE_COUNT = 200

# Use the product's compiled implementation. None of the comparison results
# from NumPy or SciPy enter the input to Node.
RUN_STUDIES = """
const { statistics } = require('./statistics')
const { study } = require('./statistical-study')
const samples = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
const results = samples.map(rows => {
  const data = statistics(rows)
  return [[0], [2], [1, 2], [0, 1], [2, 3]].map(([first, second]) =>
    study(data, { first, second }))
})
process.stdout.write(JSON.stringify(results))
"""


def evaluate(samples):
    with tempfile.TemporaryDirectory(prefix="sira-stats-") as folder:
        env = {"PATH": os.environ["PATH"], "LANG": "C.UTF-8", "HOME": folder, "NODE_ENV": "test"}
        # The shared document types include a typed slide editor. Its type
        # graph reaches the package reader and the application's @/ alias.
        # Keep strict compilation isolated from the normal Next output.
        config = Path(folder) / "tsconfig.json"
        config.write_text(json.dumps({
            "compilerOptions": {
                "target": "ES2022", "module": "commonjs", "moduleResolution": "node",
                "strict": True, "allowJs": True, "esModuleInterop": True, "skipLibCheck": True,
                "noEmitOnError": True, "rootDir": str(ROOT), "outDir": folder,
                "paths": {"@/*": [str(ROOT / "*")]},
            },
            "files": [str(ROOT / "lib/documents" / name)
                      for name in ("statistical-study.ts", "statistics.ts")],
        }), encoding="utf-8")
        subprocess.run(
            ["node", "node_modules/typescript/bin/tsc", "--project", str(config)],
            cwd=ROOT, env=env, check=True, timeout=120)
        compiled = Path(folder) / "lib/documents"
        result = subprocess.run(["node", "-e", RUN_STUDIES], cwd=compiled, env=env,
                                input=json.dumps(samples).encode(), stdout=subprocess.PIPE,
                                timeout=60, check=True)
    return json.loads(result.stdout)


def generate(randomizer, index):
    rows = [["District", "Year", "Visits", "Value"]]
    m = 2 + index % 7
    n = 2 + index % 5
    for i in range(randomizer.randint(45, 205)):
        x = randomizer.randint(-5000, 5000) / 100
        y = (index % 5 - 2) * x + randomizer.randint(-100, 100) / 1000
        sample = ["site-" + str(i % m), "0" + str(randomizer.randrange(n)), f"{x:.2f}", f"{y:.3f}"]
        rows.append(["" if randomizer.random() < 0.15 else value for value in sample])
    return rows


def compare(got, want):
    np.testing.assert_allclose(got, want, rtol=1e-10, atol=1e-11)


def summary(result, numbers):
    assert result["count"] == len(numbers)
    compare([result[k] for k in ["min", "max", "median", "mean"]],
            [np.min(numbers), np.max(numbers), np.median(numbers), np.mean(numbers)])
    if len(numbers) > 1:
        compare(result["sd"], np.std(numbers, ddof=1))
    else:
        assert result["sd"] is None


def verify(rows, results):
    frequencies, profile, means, table, fit = results
    for result in results:
        complete = sum(all(row[i] for i in result["columns"]) for row in rows)
        assert result["valid"] == complete and result["omitted"] == len(rows) - complete

    categories, counts = np.unique([r[0] for r in rows if r[0]], return_counts=True)
    assert {r["category"]: r["count"] for r in frequencies["frequencies"]} == dict(zip(categories, counts))
    summary(profile["sample"], [float(r[2]) for r in rows if r[2]])
    for group in means["groups"]:
        summary(group, [float(r[2]) for r in rows if r[1] == group["category"] and r[2]])

    a, b = zip(*[(r[0], r[1]) for r in rows if r[0] and r[1]])
    (labels, years), cells = stats.contingency.crosstab(a, b)
    chi2, _, df, expected = stats.chi2_contingency(cells, correction=False)
    assert len(table["cells"]) == cells.size
    assert table["smallExpected"] == (expected < 5).sum()
    assert df == table["df"]
    compare([table["chi2"], table["cramer"]], [chi2, association(cells, method="cramer")])
    indexed = {(r["row"], r["column"]): r for r in table["cells"]}
    for key, reference in [
        ("count", cells), ("expected", expected),
        ("rowPercent", 100 * cells / cells.sum(axis=1, keepdims=True)),
        ("columnPercent", 100 * cells / cells.sum(axis=0, keepdims=True)),
    ]:
        compare([[indexed[(v, y)][key] for y in years] for v in labels], reference)

    x, y = zip(*[(float(r[2]), float(r[3])) for r in rows if r[2] and r[3]])
    regression = stats.linregress(x, y)
    r = stats.pearsonr(x, y).statistic
    compare([fit[k] for k in ["r", "r2", "intercept", "slope"]],
            [r, r**2, regression.intercept, regression.slope])
    summary(fit["x"], x)
    summary(fit["y"], y)


if __name__ == "__main__":
    rng = random.Random(22122026)
    cases = [generate(rng, i) for i in range(SAMPLE_COUNT)]
    evaluated = evaluate(cases)
    assert len(evaluated) == len(cases)
    for values, reports in zip(cases, evaluated):
        verify(values[1:], reports)
    print(f"OK: {len(cases)} synthetic tables, {sum(len(v) for v in evaluated)} analyses, NumPy + SciPy")
