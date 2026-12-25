---
title: 相位差与波动干涉交互演示
---

# 相位差与波动干涉交互演示

本页演示如何在 Markdown 文档中嵌入一个独立、沙箱隔离的外部 HTML 交互组件（`sandbox="allow-scripts"`，自动通过 `postMessage` 同步固有高度，并在导出离线单文件 HTML 时完整内联）。

## 1. 相对相位差如何决定叠加振幅？

两列同频简谐波 $\sin(t)$ 与 $\sin(t + \Delta\phi)$ 叠加后满足：

$$
\sin(t) + \sin(t + \Delta\phi) = 2\cos\!\left(\frac{\Delta\phi}{2}\right)\sin\!\left(t + \frac{\Delta\phi}{2}\right)
$$

当 $\Delta\phi = 0$ 时完全相长（振幅翻倍）；当 $\Delta\phi = \pi$ 时完全相消（处处为零）。拖动下方沙箱滑块实时观察，也可以双击波形，或将鼠标移到图上，点击右上角的放大图标。关闭后，滑块仍停在原来的位置。

![[widgets/wave-embed.html|独立 HTML 沙箱：相位差实时波动叠加演示]]

## 2. 关联笔记

返回优化几何直觉：[[interactive-explainer#1. 为什么普通梯度走得慢？|二维二次山谷与自然梯度]]。
