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

const ngTerms = [
  { symbol: '\\eta', name: '学习率', desc: '控制每步沿预条件方向前进的标量步长；当前设定为 $\\eta$，在图中可通过滑块实时拖动。' },
  { symbol: 'F(\\theta) = H', name: '局部度量 / Fisher 矩阵', desc: '衡量参数变化对概率分布（KL 散度）的二阶敏感度；本例高斯模型中恰好等于 Hessian $\\mathrm{diag}(1, 10)$。' },
  { symbol: '\\lambda I', name: 'Tikhonov 阻尼项', desc: '防止 $F(\\theta)$ 奇异或条件数过大，同时在噪声高时平滑回退到保守步长。' },
  { symbol: '\\nabla f(\\theta)', name: '欧氏梯度', desc: '损失函数对当前参数坐标的偏导向量 $(\\theta_1,\\, 10\\theta_2)^\\top$。' },
]

const ngDerivationSteps = computed(() => {
  const eta = lr.value.toFixed(2)
  const lam = damping.value.toFixed(2)
  const s1 = (1 + damping.value).toFixed(2)
  const s2 = (kappa + damping.value).toFixed(2)
  const eff1 = (lr.value / (1 + damping.value)).toFixed(3)
  const eff2 = (lr.value * kappa / (kappa + damping.value)).toFixed(3)
  return [
    {
      title: '构造 KL 散度信任域目标',
      tag: '几何动机',
      tex: '\\Delta\\theta^\\star = \\arg\\min_{\\Delta\\theta}\\; \\nabla f(\\theta)^\\top \\Delta\\theta + \\frac{1}{2\\eta}\\, D_{\\mathrm{KL}}\\big(p_{\\theta} \\parallel p_{\\theta+\\Delta\\theta}\\big)',
      note: '普通梯度下降默认使用欧氏球 $\\|\\Delta\\theta\\|_2^2$ 限制步长；自然梯度改用概率分布空间的距离 $D_{\\mathrm{KL}}$ 衡量更新幅度。',
      why: '欧氏距离依赖参数化方式（把 $\\theta_2$ 放大 10 倍就会改变最速下降方向），而 KL 散度只看分布本身的变化，具有局部重参数化不变性。',
    },
    {
      title: '对 KL 散度做二阶泰勒展开',
      tag: 'Fisher 度量',
      tex: 'D_{\\mathrm{KL}}(p_{\\theta} \\parallel p_{\\theta+\\Delta\\theta}) \\approx \\frac{1}{2}\\, \\Delta\\theta^\\top F(\\theta)\\, \\Delta\\theta, \\qquad F_{ij}(\\theta) = \\mathbb{E}_{x\\sim p_\\theta}\\!\\left[\\frac{\\partial \\log p_\\theta}{\\partial \\theta_i}\\frac{\\partial \\log p_\\theta}{\\partial \\theta_j}\\right]',
      note: '零阶项与一阶项在 $\\Delta\\theta = 0$ 处均为 $0$，因此主导曲率由 Fisher 信息矩阵 $F(\\theta)$ 给出。',
      why: '因为 $\\mathbb{E}[\\nabla \\log p_\\theta] = \\int \\nabla p_\\theta\\,dx = \\nabla 1 = 0$，一阶项自动消去；二阶项的期望负对数 Hessian 即为 Fisher 矩阵。',
    },
    {
      title: '加入阻尼 λI 并求闭式驻点',
      tag: '线性求逆',
      tex: '\\nabla_{\\Delta\\theta}\\!\\left[g^\\top \\Delta\\theta + \\frac{1}{2\\eta}\\Delta\\theta^\\top (F + \\lambda I)\\Delta\\theta\\right] = 0 \\;\\Longrightarrow\\; \\Delta\\theta^\\star = -\\eta\\,(F + \\lambda I)^{-1} g',
      note: '令关于 $\\Delta\\theta$ 的一阶导数为零，得到带 Tikhonov 正则化的自然梯度更新方程 $(F + \\lambda I)\\Delta\\theta = -\\eta g$。',
      why: '当 $\\lambda \\to 0$ 时还原为纯自然梯度；当 $\\lambda \\gg \\|F\\|$ 时方向趋近普通梯度，但等效步长缩小为 $\\eta / \\lambda$。',
    },
    {
      title: '代入当前滑块参数（实时数值展开）',
      tag: '当前数值',
      tex: `\\begin{aligned} \\theta_1^{(t+1)} &= \\theta_1^{(t)} - \\frac{${eta}}{${s1}}\\,\\theta_1^{(t)} = (1 - ${eff1})\\,\\theta_1^{(t)} \\\\[4pt] \\theta_2^{(t+1)} &= \\theta_2^{(t)} - \\frac{${eta} \\cdot ${kappa}}{${s2}}\\,\\theta_2^{(t)} = (1 - ${eff2})\\,\\theta_2^{(t)} \\end{aligned}`,
      note: `当前 $\\eta = ${eta},\\; \\lambda = ${lam}$ 时，平缓方向 $\\theta_1$ 每步衰减因子为 $${eff1}$，陡峭方向 $\\theta_2$ 每步衰减因子为 $${eff2}$——两条轴的收敛速率被拉齐，不再受 $10\\times$ 曲率掣肘。`,
    },
  ]
})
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

达标指首次满足 $f < 0.01$。最多计算 28 步，图中只显示视窗内的轨迹，损失按实际坐标计算。蓝线的更新式如下（默认保持精简，点 **展开推导** 或 **放大** 可查看逐步推导与当前滑块数值展开）：

<math-expand
  title="自然梯度更新式 · 可展开逐步推导（随滑块实时联动）"
  :tex="liveEquation"
  :terms="ngTerms"
  :steps="ngDerivationSteps"
  takeaway="要点：自然梯度不是凭空改写学习率，而是用 $(F + \lambda I)^{-1}$ 先把各方向曲率拉平再前进；放大查看时会自动展开完整推导。"
/>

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
