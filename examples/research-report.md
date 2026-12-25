---
title: 变分量子优化收敛性实验简报
---

# 变分量子优化收敛性实验简报

本示例用于验证浅色科研排版、自动目录（TOC）、LaTeX 公式渲染、学术三线表、Mermaid 流程图以及轻量数据可视化。

## 1. 问题定义与目标函数 $L(\theta)$

考虑含参量子线路 $U(\theta) = \prod_{l=1}^{L} W_l \exp(-i \theta_l H_l)$，给定观测量 $O$，优化目标为最小化期望能量：

$$
L(\theta) = \langle 0 | U^\dagger(\theta)\, O\, U(\theta) | 0 \rangle, \qquad \theta \in \mathbb{R}^d
$$

参数更新采用自然梯度与标准一阶方法对比，Fisher 信息矩阵元素记作 $F_{ij}(\theta)$（点击下方公式卡片的 **展开推导** 或 **放大** 查看参数移位法则的完整展开计算）：

```math-expand
{
  "title": "参数移位法则（Parameter-Shift Rule）与自然梯度更新",
  "tex": "g_i(\\theta) = \\frac{\\partial L(\\theta)}{\\partial \\theta_i} = \\frac{1}{2}\\Big[L\\big(\\theta + \\tfrac{\\pi}{2} e_i\\big) - L\\big(\\theta - \\tfrac{\\pi}{2} e_i\\big)\\Big]",
  "terms": [
    { "symbol": "U_i(\\theta_i)", "name": "单参数旋转门", "desc": "形如 $e^{-i\\frac{\\theta_i}{2} H_i}$，其中生成元满足 $H_i^2 = I$（如泡利算符）。" },
    { "symbol": "O", "name": "厄米观测量", "desc": "对应待求基态能量的哈密顿量，目标函数为 $L(\\theta)=\\langle 0|U^\\dagger O U|0\\rangle$。" },
    { "symbol": "F_{ij}(\\theta)", "name": "量子 Fisher 度量", "desc": "衡量量子态流形上的 Fubini-Study 距离，用于对梯度做自然梯度预条件。" }
  ],
  "steps": [
    {
      "title": "隔离第 i 个含参旋转门",
      "tag": "线路分解",
      "tex": "L(\\theta_i) = \\langle \\psi |\\, U_i^\\dagger(\\theta_i)\\, \\tilde{O}\\, U_i(\\theta_i) \\,| \\psi \\rangle, \\qquad U_i(\\theta_i) = e^{-i\\frac{\\theta_i}{2} H_i}",
      "note": "把第 $i$ 个旋转门之前的状态吸收为 $|\\psi\\rangle$，把之后的线路与观测量吸收为有效观测量 $\\tilde{O}$。"
    },
    {
      "title": "对旋转门直接求导",
      "tag": "对易子形式",
      "tex": "\\frac{\\partial L}{\\partial \\theta_i} = \\frac{i}{2}\\langle \\psi |\\, U_i^\\dagger(\\theta_i)\\, [H_i, \\tilde{O}]\\, U_i(\\theta_i) \\,| \\psi \\rangle",
      "note": "利用 $\\partial_{\\theta_i} U_i = -\\frac{i}{2} H_i U_i$ 与乘积求导法则，梯度化为生成元 $H_i$ 与 $\\tilde{O}$ 的对易子期望。"
    },
    {
      "title": "利用 H² = I 的欧拉恒等式展开 ±π/2 移位",
      "tag": "精确恒等式",
      "tex": "U_i\\!\\left(\\pm\\frac{\\pi}{2}\\right) = \\frac{1}{\\sqrt{2}}(I \\mp i H_i) \\;\\Longrightarrow\\; U_i^\\dagger\\!\\left(+\\tfrac{\\pi}{2}\\right)\\tilde{O}U_i\\!\\left(+\\tfrac{\\pi}{2}\\right) - U_i^\\dagger\\!\\left(-\\tfrac{\\pi}{2}\\right)\\tilde{O}U_i\\!\\left(-\\tfrac{\\pi}{2}\\right) = i[H_i, \\tilde{O}]",
      "note": "交叉项正好相减得到 $i[H_i, \\tilde{O}]$，两边同除以 $2$ 即得精确解析梯度，完全没有有限差分截断误差。",
      "why": "核心条件是 $H_i$ 仅有 $\\pm 1$ 两个本征值（$H_i^2 = I$）。因此 $L(\\theta_i)$ 是 $\\theta_i$ 的纯一阶三角多项式 $a + b\\cos\\theta_i + c\\sin\\theta_i$，其导数严格等于 $\\frac{1}{2}[L(\\theta_i+\\frac{\\pi}{2}) - L(\\theta_i-\\frac{\\pi}{2})]$。"
    },
    {
      "title": "结合量子自然梯度预条件更新",
      "tag": "参数更新",
      "tex": "\\theta^{(t+1)} = \\theta^{(t)} - \\eta\\,\\big(F(\\theta^{(t)}) + \\lambda I\\big)^{-1} g(\\theta^{(t)})",
      "note": "将移位测得的梯度 $g(\\theta)$ 乘以正则化后的 Fisher 度量逆矩阵，完成一步流形最速下降。"
    }
  ],
  "takeaway": "参数移位法用两次 $\\pm\\frac{\\pi}{2}$ 大步长硬件测量替代小步长数值差分，在高采样噪声下依然保持无偏精确梯度。"
}
```

注意：文本中的价格表述如 $5 或 $10 不会被误识别为公式，而含下标的行内公式 $a_i + b_j = c_{i,j}$ 也不会被 Markdown 斜体规则破坏。

## 2. 实验流程

```mermaid
flowchart LR
    A["初态制备 |0⟩⊗n"] --> B["参数化线路 U(θ)"]
    B --> C{"测量采样 N 次"}
    C -->|能量与梯度| D["计算 F(θ) + λI"]
    D --> E["参数更新 θ ← θ - η Δθ"]
    E -->|未收敛| B
    E -->|达到阈值| F["输出基态能量近似"]
```

## 3. 主要指标对比（三线表）

表 1：在 12-qubit TFIM 模型（$J = 1.0, h = 0.8$，10 组随机种子）上的收敛结果对比。

| 优化器 | 最终误差 $\Delta E$ | 达到 $10^{-3}$ 所需步数 | 单步测量预算 | 收敛稳定性 |
| :--- | :---: | :---: | :---: | ---: |
| SGD ($\eta = 0.05$) | $4.8 \times 10^{-3}$ | $> 200$ | $1 \times$ | 中等 |
| Adam | $1.6 \times 10^{-3}$ | $168$ | $1 \times$ | 较好 |
| QNG ($\lambda = 10^{-2}$) | $3.1 \times 10^{-4}$ | $64$ | $2.4 \times$ | 高 |

## 4. 收敛曲线可视化

```chart
{
  "type": "line",
  "title": "不同优化器能量误差收敛对比（均值）",
  "labels": ["0", "25", "50", "75", "100", "125", "150", "175", "200"],
  "xLabel": "迭代步数 (Iterations)",
  "yLabel": "能量误差 ΔE",
  "series": [
    { "name": "SGD", "data": [0.42, 0.24, 0.14, 0.085, 0.052, 0.031, 0.018, 0.0095, 0.0048] },
    { "name": "Adam", "data": [0.42, 0.18, 0.082, 0.039, 0.019, 0.0092, 0.0041, 0.0021, 0.0016] },
    { "name": "QNG (Ours)", "data": [0.42, 0.095, 0.019, 0.0042, 0.0014, 0.00068, 0.00042, 0.00034, 0.00031] }
  ]
}
```

### 4.1 关键更新代码片段

```python
def qng_step(theta, grad, fisher, lr=0.08, damping=1e-2):
        reg_fisher = fisher + damping * np.eye(len(theta))
        direction = np.linalg.solve(reg_fisher, grad)
        return theta - lr * direction
```
