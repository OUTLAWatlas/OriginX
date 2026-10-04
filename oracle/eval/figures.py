"""Paper figures, drawn from the JSON the experiments wrote.

Reads results rather than recomputing them, so a figure can never disagree with
the numbers the paper quotes: rerun the experiment, redraw, done.

Palette is the validated categorical set (adjacent-pair CVD Delta E 9.1, normal
vision 22.9). Aqua and yellow sit under 3:1 on this surface, so every series
also carries a distinct marker and line style: identity never rests on color
alone, which is also what makes these readable printed in grayscale.
"""

from __future__ import annotations

import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

RESULTS = Path(__file__).resolve().parent / "results"
FIGURES = Path(__file__).resolve().parent / "figures"

SURFACE = "#fcfcfb"
INK = "#0b0b0b"
INK_SOFT = "#52514e"
GRID = "#dedcd6"

# Validated categorical slots, in fixed order. Never cycled, never re-ordered.
BLUE, ORANGE, AQUA, YELLOW = "#2a78d6", "#eb6834", "#1baf7a", "#eda100"


def _style():
    plt.rcParams.update(
        {
            "figure.facecolor": SURFACE,
            "axes.facecolor": SURFACE,
            "savefig.facecolor": SURFACE,
            "font.size": 9,
            "axes.labelsize": 9,
            "axes.titlesize": 10,
            "axes.titleweight": "semibold",
            "axes.edgecolor": GRID,
            "axes.labelcolor": INK,
            "text.color": INK,
            "xtick.color": INK_SOFT,
            "ytick.color": INK_SOFT,
            "xtick.labelsize": 8,
            "ytick.labelsize": 8,
            "legend.frameon": False,
            "legend.fontsize": 8,
            "lines.linewidth": 2,
            "lines.markersize": 5,
            "figure.dpi": 150,
        }
    )


def _recede(ax):
    """Grid and spines stay behind the data, never compete with it."""
    ax.grid(True, color=GRID, linewidth=0.6, alpha=0.9)
    ax.set_axisbelow(True)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    for side in ("left", "bottom"):
        ax.spines[side].set_color(GRID)


def _load(name: str) -> dict:
    return json.loads((RESULTS / f"{name}.json").read_text())


def _save(fig, name: str) -> Path:
    FIGURES.mkdir(parents=True, exist_ok=True)
    path = FIGURES / f"{name}.png"
    fig.savefig(path, bbox_inches="tight")
    fig.savefig(FIGURES / f"{name}.pdf", bbox_inches="tight")  # vector, for the paper
    plt.close(fig)
    return path


def convergence():
    """Does TMC approach exact Shapley as K grows, and does the payout settle?"""
    data = _load("convergence")
    rows = data["rows"]
    ks = [r["k_rounds"] for r in rows]
    means = [r["mean_abs_error"] for r in rows]
    lows = [r["min_abs_error"] for r in rows]
    highs = [r["max_abs_error"] for r in rows]

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(8.4, 3.3))

    # The spread matters: one seed per K reads as noise, not convergence.
    ax1.fill_between(ks, lows, highs, color=BLUE, alpha=0.15, linewidth=0)
    ax1.plot(ks, means, color=BLUE, marker="o", zorder=3)
    ax1.set_xscale("log")
    ax1.set_xticks(ks)
    ax1.get_xaxis().set_major_formatter(matplotlib.ticker.ScalarFormatter())
    ax1.set_xlabel("Monte Carlo permutations (K)")
    ax1.set_ylabel("Mean absolute error vs exact")
    ax1.set_title("Error falls with K", loc="left")
    ax1.annotate(
        f"shaded: min-max over {data['seeds_per_k']} seeds",
        xy=(0.97, 0.9),
        xycoords="axes fraction",
        ha="right",
        fontsize=7.5,
        color=INK_SOFT,
    )
    _recede(ax1)

    # The panel that decides anything: how far the payout moves. Contributors
    # are paid from shareBps, so this is the error in the units that are spent.
    gaps = [r["mean_max_bps_gap"] for r in rows]
    worst = [r["worst_max_bps_gap"] for r in rows]
    ax2.fill_between(ks, gaps, worst, color=ORANGE, alpha=0.15, linewidth=0)
    ax2.plot(ks, gaps, color=ORANGE, marker="s", zorder=3)
    ax2.set_xscale("log")
    ax2.set_xticks(ks)
    ax2.get_xaxis().set_major_formatter(matplotlib.ticker.ScalarFormatter())
    ax2.set_xlabel("Monte Carlo permutations (K)")
    ax2.set_ylabel("Max share gap vs exact (bps)")
    ax2.set_title("But the payout is still moving", loc="left")
    ax2.annotate(
        f"{gaps[-1]:.0f} bps at K={ks[-1]}, still {gaps[-1]/100:.1f}% of the pool",
        xy=(ks[-1], gaps[-1]),
        xytext=(-8, 34),
        textcoords="offset points",
        ha="right",
        fontsize=7.5,
        color=INK_SOFT,
    )
    _recede(ax2)

    fig.tight_layout()
    return _save(fig, "convergence")


def gas():
    """Terminal on-chain cost against the target, as the problem grows."""
    data = _load("gas_benchmark")
    cases = data["cases"]
    traces = [c["trace_steps"] for c in cases]
    terminal = [c["gas"]["submit_tree_proof"] for c in cases]
    l1 = [c["l1_rounds"] for c in cases]
    l2 = [c["l2_rounds"] for c in cases]

    # Two panels, not two y-axes on one plot: different units never share a scale.
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(8.4, 3.2))

    ax1.axhline(data["target_gas"], color=INK_SOFT, linestyle=(0, (4, 3)), linewidth=1.2)
    ax1.annotate(
        f"target {data['target_gas']:,} gas",
        xy=(traces[0], data["target_gas"]),
        xytext=(0, 5),
        textcoords="offset points",
        fontsize=7.5,
        color=INK_SOFT,
    )
    ax1.plot(traces, terminal, color=BLUE, marker="o", zorder=3)
    ax1.set_xscale("log")
    ax1.set_ylim(0, data["target_gas"] * 1.25)
    ax1.set_xlabel("Evaluation trace length (steps)")
    ax1.set_ylabel("Gas to replay one tree on-chain")
    ax1.set_title("Terminal cost stays flat", loc="left")
    ax1.get_yaxis().set_major_formatter(matplotlib.ticker.StrMethodFormatter("{x:,.0f}"))
    _recede(ax1)

    ax2.plot(traces, l1, color=ORANGE, marker="s", label="Level 1 (trace)", zorder=3)
    ax2.plot(traces, l2, color=AQUA, marker="^", linestyle="--", label="Level 2 (trees)", zorder=3)
    ax2.set_xscale("log")
    ax2.set_xlabel("Evaluation trace length (steps)")
    ax2.set_ylabel("Interactive bisection rounds")
    ax2.set_title("Rounds grow as log2", loc="left")
    ax2.legend(loc="upper left")
    _recede(ax2)

    fig.tight_layout()
    return _save(fig, "gas")


def quality_recovery():
    """Does the valuation separate clean contributors from corrupted ones?"""
    data = _load("quality_recovery")
    results = data["results"]
    n = data["n_contributors"]

    fig, axes = plt.subplots(1, len(results), figsize=(3.0 * len(results), 3.1), sharey=True)
    if len(results) == 1:
        axes = [axes]

    for ax, res in zip(axes, results):
        corrupted = {int(k): v for k, v in res["corruption"].items()}
        values = res["shapley_values"]
        # Two identities only: clean vs corrupted. Severity rides the x labels.
        colors = [ORANGE if i in corrupted else BLUE for i in range(n)]
        ax.bar(range(n), values, color=colors, width=0.68)
        ax.axhline(0, color=INK_SOFT, linewidth=0.8)
        ax.set_xticks(range(n))
        ax.set_xticklabels(
            [f"{int(corrupted[i]*100)}%" if i in corrupted else "clean" for i in range(n)],
            fontsize=7.5,
            rotation=45,
            ha="right",
        )
        ax.set_title(res["dataset"].replace("_", " "), loc="left")
        _recede(ax)

    axes[0].set_ylabel("Shapley value")
    handles = [
        plt.Rectangle((0, 0), 1, 1, color=BLUE),
        plt.Rectangle((0, 0), 1, 1, color=ORANGE),
    ]
    fig.legend(
        handles,
        ["clean", "corrupted (label flip rate)"],
        loc="lower center",
        ncol=2,
        bbox_to_anchor=(0.5, -0.04),
    )
    fig.tight_layout()
    return _save(fig, "quality_recovery")


def loo_separation():
    """Novel vs redundant marginal AUC as the pool saturates.

    Two panels because label noise sits an order of magnitude below the rest:
    on one shared scale it flattens the novel-vs-duplicate gap, which is the
    thing the figure exists to show.
    """
    data = _load("loo_separation")
    rows = data["rows"]
    pools = [r["pool_size"] for r in rows]

    series = [
        ("novel", BLUE, "o", "-"),
        ("exact_duplicate", ORANGE, "s", "--"),
        ("near_duplicate", AQUA, "^", "-."),
        ("label_noise", YELLOW, "D", ":"),
    ]

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(8.4, 3.3))

    for label, color, marker, style in series:
        ys = [r["margins"][label] for r in rows]
        ax1.plot(pools, ys, color=color, marker=marker, linestyle=style, label=label.replace("_", " "), zorder=3)
    ax1.axhline(0, color=INK_SOFT, linewidth=0.8)
    ax1.set_xticks(pools)
    ax1.set_xlabel("Shards already in the pool")
    ax1.set_ylabel("Marginal AUC of the candidate")
    ax1.set_title("Every candidate type", loc="left")
    ax1.legend(loc="lower right")
    _recede(ax1)

    # The claim that actually survives: novel stays above every redundant
    # candidate, but by a margin that decays as the pool saturates.
    seps = [r["separation"] for r in rows]
    ax2.axhline(0, color=INK_SOFT, linewidth=0.8)
    ax2.plot(pools, seps, color=BLUE, marker="o", zorder=3)
    ax2.fill_between(pools, 0, seps, color=BLUE, alpha=0.12, linewidth=0)
    ax2.set_xticks(pools)
    ax2.set_xlabel("Shards already in the pool")
    ax2.set_ylabel("Novel minus best redundant")
    ax2.set_title("Separation holds, but the margin is unstable", loc="left")
    ax2.annotate(
        "always positive, but dips to 0.0005",
        xy=(pools[0], seps[0]),
        xytext=(4, 10),
        textcoords="offset points",
        fontsize=7.5,
        color=INK_SOFT,
    )
    _recede(ax2)

    fig.tight_layout()
    return _save(fig, "loo_separation")


def draw_all():
    _style()
    drawn = []
    for fn in (convergence, gas, quality_recovery, loo_separation):
        try:
            drawn.append(fn())
        except FileNotFoundError as e:
            print(f"skipped {fn.__name__}: missing results ({e})")
    return drawn


if __name__ == "__main__":
    for path in draw_all():
        print(f"wrote {path}")
