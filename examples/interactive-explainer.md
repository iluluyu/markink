---
title: 自然梯度一定更快吗？二维二次山谷直觉
---

<script setup>
const kappa = 10
const x0 = 2.8
const y0 = 0.9
const maxSteps = 28
const targetLoss = 0.01

const lr = ref(0.14)
const damping = ref(0.20)

const lossAt = (x, y) => 0.5 * (x * x + kappa * y * y)

function simulate(useNatural) {
  let x = x0
  let y = y0
  const pts = [{ x, y, loss: lossAt(x, y) }]
  let hitStep = null
  for (let t = 1; t <= maxSteps; t++) {
    const gx = x
    const gy = kappa * y
    const dx = useNatural ? gx / (1 + damping.value) : gx
    const dy = useNatural ? gy / (kappa + damping.value) : gy
    x -= lr.value * dx
    y -= lr.value * dy
    const loss = lossAt(x, y)
    pts.push({ x, y, loss })
    if (hitStep === null && loss < targetLoss) hitStep = t
  }
  return { pts, hitStep, finalLoss: pts[pts.length - 1].loss }
}

const gdRun = computed(() => simulate(false))
const ngRun = computed(() => simulate(true))

const toSvgX = (x) => 330 + x * 88
const toSvgY = (y) => 150 - y * 88
const polyOf = (pts) => pts.map((p) => `${toSvgX(p.x).toFixed(1)},${toSvgY(p.y).toFixed(1)}`).join(' ')

const gdPoly = computed(() => polyOf(gdRun.value.pts))
const ngPoly = computed(() => polyOf(ngRun.value.pts))
const gdLabel = computed(() => gdRun.value.hitStep !== null ? `${gdRun.value.hitStep} 步达标` : `>${maxSteps} 步（终值 ${gdRun.value.finalLoss.toFixed(3)}）`)
const ngLabel = computed(() => ngRun.value.hitStep !== null ? `${ngRun.value.hitStep} 步达标` : `>${maxSteps} 步（终值 ${ngRun.value.finalLoss.toFixed(3)}）`)

const liveEquation = computed(() =>
  `\\theta^{(t+1)} = \\theta^{(t)} - ${lr.value.toFixed(2)}\\,(H + ${damping.value.toFixed(2)} I)^{-1} \\nabla f(\\theta^{(t)}), \\quad H = \\mathrm{diag}(1, ${kappa})`
)
</script>

# 自然梯度一定更快吗？二维二次山谷直觉

> [!SUMMARY] 一句话直觉
> 不一定。普通梯度下降的稳定步长受最陡方向限制。自然梯度可以放宽这个限制，但在相同学习率下，加阻尼也可能让它走得更慢。

## 1. 为什么普通梯度走得慢？

下面用一个简单的**二维示意二次山谷模型**来建立几何直觉（非真实量子硬件实验数据，仅用于演示曲率差异对优化路径的影响）：

$$
f(\theta_1, \theta_2) = \frac{1}{2}\big(\theta_1^2 + 10\,\theta_2^2\big), \qquad \theta^{(0)} = (2.8,\, 0.9)
$$

这里把 $f$ 看作固定协方差 $H^{-1}$ 的高斯分布在零观测处的负对数似然（略去常数），参数是均值。因此 Fisher 度量恰好等于 Hessian：$F=H=\mathrm{diag}(1,10)$。一般模型并不满足这个等式。两条路径都使用精确梯度，没有随机采样。

沿 $\theta_2$ 方向的曲率是 $\theta_1$ 方向的 $10$ 倍。从同一起点出发，当学习率 $\eta =$ **{{ lr.toFixed(2) }}**、阻尼 $\lambda =$ **{{ damping.toFixed(2) }}** 时，两条路径在同一模型上的实时计算结果为：

- **普通梯度下降（橙色）**：**{{ gdLabel }}**（陡方向每步乘以 $1-10\eta$；$\eta=0.20$ 时等幅振荡，再大就发散）。
- **曲率校正 / 自然梯度（蓝色）**：**{{ ngLabel }}**（两个方向的梯度分别除以 $1+\lambda$ 和 $10+\lambda$）。

达标指首次满足 $f < 0.01$。最多计算 28 步，图中只显示视窗内的轨迹，损失按实际坐标计算。蓝线的更新式为：

<katex-math :tex="liveEquation" display />

<div class="figure-block widget-frame" data-visual="widget" data-zoomable="true">
  <div style="display:flex;gap:22px;flex-wrap:wrap;align-items:center;margin-bottom:14px;font-size:0.86rem;color:var(--text-muted)">
    <label style="display:flex;flex-direction:column;gap:4px">
      <span>学习率 η = <strong style="color:var(--text-main)">{{ lr.toFixed(2) }}</strong></span>
      <input type="range" v-model.number="lr" min="0.04" max="0.28" step="0.01" style="width:190px">
    </label>
    <label style="display:flex;flex-direction:column;gap:4px">
      <span>阻尼项 λ = <strong style="color:var(--text-main)">{{ damping.toFixed(2) }}</strong></span>
      <input type="range" v-model.number="damping" min="0.00" max="2.50" step="0.05" style="width:190px">
    </label>
    <button type="button" class="md-btn" @click="lr = 0.14; damping = 0.20">重置默认</button>
    <button type="button" class="md-btn" @click="lr = 0.21; damping = 0.10">观察 GD 震荡</button>
  </div>
  <svg viewBox="0 0 660 300" style="width:100%;height:auto">
    <defs>
      <clipPath id="valley-clip"><rect x="24" y="16" width="612" height="268" rx="8" /></clipPath>
    </defs>
    <ellipse cx="330" cy="150" rx="260" ry="82" fill="none" stroke="var(--border-light)" stroke-width="1.2" />
    <ellipse cx="330" cy="150" rx="185" ry="58" fill="none" stroke="var(--border-light)" stroke-width="1.2" />
    <ellipse cx="330" cy="150" rx="110" ry="35" fill="none" stroke="var(--border-strong)" stroke-width="1.15" opacity="0.72" />
    <ellipse cx="330" cy="150" rx="48" ry="15" fill="none" stroke="var(--border-strong)" stroke-width="1.15" opacity="0.88" />
    <line x1="36" y1="150" x2="624" y2="150" stroke="var(--border-strong)" stroke-dasharray="4 4" opacity="0.75" />
    <line x1="330" y1="22" x2="330" y2="278" stroke="var(--border-strong)" stroke-dasharray="4 4" opacity="0.75" />
    <g clip-path="url(#valley-clip)">
      <polyline :points="gdPoly" fill="none" stroke="#e05a2b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" opacity="0.9" />
      <polyline :points="ngPoly" fill="none" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
    </g>
    <circle :cx="toSvgX(x0)" :cy="toSvgY(y0)" r="5" fill="var(--text-main)" />
    <circle cx="330" cy="150" r="4" fill="#14b8a6" />
    <text :x="toSvgX(x0) + 8" :y="toSvgY(y0) - 6" font-size="11.5" fill="var(--text-main)">起点 θ⁽⁰⁾</text>
    <text x="338" y="143" font-size="11.5" fill="#14b8a6">极小值 (0, 0)</text>
    <text x="618" y="168" text-anchor="end" font-size="11.5" fill="var(--text-faint)">θ₁（平缓方向）</text>
    <text x="338" y="34" font-size="11.5" fill="var(--text-faint)">θ₂（陡峭方向，曲率 10×）</text>
    <g transform="translate(24, 24)">
      <line x1="0" y1="6" x2="18" y2="6" stroke="#e05a2b" stroke-width="2.4" />
      <text x="24" y="10" font-size="11.5" fill="var(--text-muted)">普通梯度下降（GD）</text>
      <line x1="0" y1="26" x2="18" y2="26" stroke="var(--accent)" stroke-width="2.6" />
      <text x="24" y="30" font-size="11.5" fill="var(--text-muted)">自然梯度（带阻尼 λ）</text>
    </g>
  </svg>
</div>

> [!TIP] 试着对比两种极端设置
> 先点 **观察 GD 震荡**（$\eta = 0.21$），再把阻尼 $\lambda$ 从 `0.00` 拉大到 `2.50`：蓝线沿平缓方向走得越来越慢。大阻尼只让更新**方向**趋近普通梯度，等效学习率约为 $\eta/\lambda$，不会恢复到原步长。

## 2. 自然梯度在算法里多做了哪一步？

```svg
<svg viewBox="0 0 760 190" xmlns="http://www.w3.org/2000/svg" font-family="inherit">
  <defs>
    <marker id="arrow-clean" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 1.5 1.5 L 8.5 5 L 1.5 8.5" fill="none" stroke="var(--text-faint)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    </marker>
  </defs>
  <rect x="20" y="48" width="186" height="94" rx="14" fill="var(--bg-widget)" stroke="var(--border-strong)"/>
  <text x="113" y="86" text-anchor="middle" font-size="14" font-weight="600" fill="var(--text-main)">1. 计算梯度</text>
  <text x="113" y="110" text-anchor="middle" font-size="12" fill="var(--text-muted)">计算当前梯度 g(θ)</text>

  <line x1="206" y1="95" x2="278" y2="95" stroke="var(--text-faint)" stroke-width="1.6" marker-end="url(#arrow-clean)"/>

  <rect x="286" y="38" width="192" height="114" rx="14" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="1.3"/>
  <text x="382" y="78" text-anchor="middle" font-size="14" font-weight="600" fill="var(--accent)">2. 局部度量求逆</text>
  <text x="382" y="102" text-anchor="middle" font-size="12" fill="var(--text-main)">求解 (F + λI) Δθ = g</text>
  <text x="382" y="124" text-anchor="middle" font-size="11.5" fill="var(--accent)">缓解方向间尺度失衡</text>

  <line x1="478" y1="95" x2="550" y2="95" stroke="var(--text-faint)" stroke-width="1.6" marker-end="url(#arrow-clean)"/>

  <rect x="558" y="48" width="182" height="94" rx="14" fill="var(--bg-widget)" stroke="var(--border-strong)"/>
  <text x="649" y="86" text-anchor="middle" font-size="14" font-weight="600" fill="var(--text-main)">3. 参数更新</text>
  <text x="649" y="110" text-anchor="middle" font-size="12" fill="var(--text-muted)">沿流形最速下降前进</text>
</svg>
```

## 3. 什么时候值得付出额外计算代价？

```vue
<template>
  <div class="step-box">
    <div class="step-pills">
      <button v-for="(item, idx) in steps" :key="idx" :class="{ active: current === idx }" @click="current = idx">
        {{ item.tag }}
      </button>
    </div>
    <div class="step-detail">
      <div class="step-title">{{ steps[current].title }}</div>
      <p class="step-text">{{ steps[current].body }}</p>
    </div>
  </div>
</template>

<script setup>
const current = ref(0)
const steps = [
  { tag: '何时收益最大', title: '条件数大、参数强耦合的场景', body: '当损失面存在狭长山谷（例如深层变分线路或尺度差异大的物理参数）时，普通一阶方法容易来回震荡，合适的度量预条件可能减少迭代步数。' },
  { tag: '如何控制开销', title: '块对角近似平衡精度与采样成本', body: '完整稠密 Fisher 矩阵有 O(d²) 个元素；工程上常按线路层采用块对角近似，把单步采样开销压低到可接受范围。' },
  { tag: '为何需要阻尼 λ', title: '防止冗余参数导致矩阵奇异', body: '过参数化模型中 Fisher 矩阵往往存在接近零的特征值，加入 λI 既保证线性方程稳定可解，又能在高噪声阶段平滑回退到保守步长。' },
]
</script>

<style scoped>
.step-pills { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.step-detail { padding: 12px 14px; border-radius: 10px; background: var(--bg-paper); border: 1px solid var(--border-light); }
.step-title { font-weight: 650; font-size: 0.96rem; margin-bottom: 4px; color: var(--text-main); }
.step-text { margin: 0; font-size: 0.9rem; color: var(--text-muted); line-height: 1.65; }
</style>
```

## 4. 延伸阅读与双链

- 实验数据对比：见 [[research-report#3. 主要指标对比（三线表）|12-qubit TFIM 收敛结果三线表]]（悬停可预览目标章节摘要，点击直接跳转）。
- 独立 HTML 沙箱演示：见 [[wave-interference|相位差与波动干涉交互演示]]。
