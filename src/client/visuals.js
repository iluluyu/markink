(function () {
  var app = (window.__MDP__ = window.__MDP__ || {});
  var activeVueApps = [];
  var activeCharts = [];
  var dynamicStyleNodes = [];
  var scopeCounter = 0;
  var renderGen = 0;
  // Mermaid has global configuration and mutates its nodes asynchronously.
  var mermaidQueue = Promise.resolve();

  function disposeVisuals() {
    renderGen++;
    activeVueApps.forEach(function (vapp) { try { vapp.unmount(); } catch (_) {} });
    activeVueApps = [];
    activeCharts.forEach(function (ch) {
      if (ch.canvas) delete ch.canvas._chartDone;
      try { ch.destroy(); } catch (_) {}
    });
    activeCharts = [];
    dynamicStyleNodes.forEach(function (n) { n.remove(); });
    dynamicStyleNodes = [];
  }

  function buildVueSetupFn(compiled) {
    var katexHelper = function (tex, display) {
      if (typeof katex === 'undefined') return String(tex || '');
      try {
        return katex.renderToString(String(tex || ''), {
          displayMode: Boolean(display),
          throwOnError: false,
          strict: false,
          trust: true,
        });
      } catch (_) {
        return '<span class="math-error">' + String(tex || '') + '</span>';
      }
    };
    if (!compiled || !compiled.code) {
      return function () { return { katexHtml: katexHelper, renderKatex: katexHelper }; };
    }
    var body =
      'var ref=__v.ref,reactive=__v.reactive,computed=__v.computed,watch=__v.watch,watchEffect=__v.watchEffect,' +
      'onMounted=__v.onMounted,onUnmounted=__v.onUnmounted,nextTick=__v.nextTick,toRef=__v.toRef,toRefs=__v.toRefs,' +
      'shallowRef=__v.shallowRef,triggerRef=__v.triggerRef,markRaw=__v.markRaw,readonly=__v.readonly,unref=__v.unref,' +
      'isRef=__v.isRef,defineComponent=__v.defineComponent,h=__v.h,provide=__v.provide,inject=__v.inject;' +
      'var katexHtml=__k,renderKatex=__k;\n' +
      '{\n' + compiled.code +
      '\nreturn Object.assign({katexHtml:__k,renderKatex:__k},__mdComponent.setup(__props,__ctx));\n}';
    var runner = new Function('__v', '__k', '__props', '__ctx', body);
    return function (props, ctx) { return runner(window.Vue, katexHelper, props, ctx); };
  }

  function escapeHtmlInline(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function renderKatexTex(tex, display) {
    if (typeof katex === 'undefined') return escapeHtmlInline(tex || '');
    try {
      return katex.renderToString(String(tex || ''), {
        displayMode: Boolean(display),
        throwOnError: false,
        strict: false,
        trust: true,
      });
    } catch (_) {
      return '<span class="math-error">' + escapeHtmlInline(tex || '') + '</span>';
    }
  }

  // Safely render plain prose with inline $...$ KaTeX math, `code`, and **bold** inside <math-expand>.
  function renderRichMathText(raw) {
    var src = String(raw || '');
    if (!src) return '';
    var tokens = [];
    var out = src.replace(/\\\$/g, function () {
      tokens.push('$');
      return '\u0000T' + (tokens.length - 1) + '\u0000';
    }).replace(/\$([^$\n]+?)\$/g, function (full, expr) {
      var trimmed = expr.trim();
      if (!trimmed) return full;
      tokens.push('<span class="math-inline">' + renderKatexTex(trimmed, false) + '</span>');
      return '\u0000T' + (tokens.length - 1) + '\u0000';
    }).replace(/`([^`\n]+)`/g, function (_full, code) {
      tokens.push('<code>' + escapeHtmlInline(code) + '</code>');
      return '\u0000T' + (tokens.length - 1) + '\u0000';
    });
    out = escapeHtmlInline(out).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return out.replace(/\u0000T(\d+)\u0000/g, function (_m, idx) { return tokens[Number(idx)] || ''; });
  }

  var MathExpandComponent = {
    name: 'MathExpand',
    props: {
      title: { type: String, default: '' },
      tex: { type: String, default: '' },
      summary: { type: String, default: '' },
      steps: { type: Array, default: function () { return []; } },
      terms: { type: Array, default: function () { return []; } },
      takeaway: { type: String, default: '' },
      defaultOpen: { type: Boolean, default: false },
      defaultMode: { type: String, default: 'steps' },
    },
    data: function () {
      return {
        expanded: Boolean(this.defaultOpen),
        mode: this.defaultMode === 'all' ? 'all' : 'steps',
        stepIndex: 0,
        openWhy: Object.create(null),
        copiedKey: '',
        inLightbox: false,
        wasOpenBeforeLightbox: false,
        userToggledInLightbox: false,
      };
    },
    computed: {
      mainTex: function () {
        return this.tex || this.summary || '';
      },
      mainHtml: function () {
        return renderKatexTex(this.mainTex, true);
      },
      safeSteps: function () {
        return Array.isArray(this.steps) ? this.steps.filter(Boolean) : [];
      },
      safeTerms: function () {
        return Array.isArray(this.terms) ? this.terms.filter(Boolean) : [];
      },
      hasDetails: function () {
        return this.safeSteps.length > 0 || this.safeTerms.length > 0 || Boolean(this.takeaway);
      },
      activeStep: function () {
        if (!this.safeSteps.length) return null;
        var idx = Math.max(0, Math.min(this.stepIndex, this.safeSteps.length - 1));
        return this.safeSteps[idx];
      },
      expandLabel: function () {
        if (this.expanded) return '收起推导';
        if (this.safeSteps.length) return '展开推导 · ' + this.safeSteps.length + ' 步';
        if (this.safeTerms.length) return '符号拆解 · ' + this.safeTerms.length + ' 项';
        return '查看细节';
      },
    },
    watch: {
      steps: function (list) {
        if (Array.isArray(list) && this.stepIndex >= list.length) {
          this.stepIndex = Math.max(0, list.length - 1);
        }
      },
    },
    mounted: function () {
      var self = this;
      this._onLbEnter = function () {
        self.wasOpenBeforeLightbox = self.expanded;
        self.userToggledInLightbox = false;
        self.inLightbox = true;
        if (!self.expanded && self.hasDetails) {
          self.expanded = true;
          if (!self.safeSteps.length && self.safeTerms.length) self.mode = 'terms';
        }
        self.$nextTick(function () {
          if (app.fitLightbox) app.fitLightbox();
        });
      };
      this._onLbLeave = function () {
        self.inLightbox = false;
        if (!self.wasOpenBeforeLightbox && !self.userToggledInLightbox) {
          self.expanded = false;
        }
      };
      if (this.$el && this.$el.addEventListener) {
        this.$el.addEventListener('markink:lightbox-enter', this._onLbEnter);
        this.$el.addEventListener('markink:lightbox-leave', this._onLbLeave);
      }
    },
    beforeUnmount: function () {
      if (this.$el && this.$el.removeEventListener) {
        this.$el.removeEventListener('markink:lightbox-enter', this._onLbEnter);
        this.$el.removeEventListener('markink:lightbox-leave', this._onLbLeave);
      }
    },
    methods: {
      renderTex: function (tex, display) { return renderKatexTex(tex, display); },
      renderRich: function (txt) { return renderRichMathText(txt); },
      toggleExpand: function () {
        this.expanded = !this.expanded;
        if (this.inLightbox) this.userToggledInLightbox = true;
        if (this.expanded && !this.safeSteps.length && this.safeTerms.length) this.mode = 'terms';
        this.$nextTick(function () {
          if (this.inLightbox && app.fitLightbox) app.fitLightbox();
          if (app.syncCanvasStage) app.syncCanvasStage();
          document.dispatchEvent(new Event('preview:geometry'));
        });
      },
      openZoom: function () {
        if (app.openLightbox && this.$el) app.openLightbox(this.$el);
      },
      selectStep: function (idx) {
        if (!this.safeSteps.length) return;
        this.stepIndex = Math.max(0, Math.min(idx, this.safeSteps.length - 1));
      },
      toggleWhy: function (idx) {
        this.openWhy[idx] = !this.openWhy[idx];
      },
      copyLatex: function (tex, key) {
        var self = this;
        if (!tex || !app.copyText) return;
        app.copyText('$$\n' + String(tex).trim() + '\n$$').then(function () {
          self.copiedKey = key;
          setTimeout(function () { if (self.copiedKey === key) self.copiedKey = ''; }, 1400);
        });
      },
    },
    template:
      '<section class="figure-block widget-frame math-expand-card" :class="{ \'is-expanded\': expanded, \'lightbox-promoted-widget\': inLightbox }" data-visual="widget" data-zoomable="true" data-custom-toolbar="true" :data-tex="mainTex">' +
        '<header class="math-expand-head">' +
          '<div class="math-expand-title-wrap">' +
            '<span class="math-expand-badge" aria-hidden="true">∑</span>' +
            '<span class="math-expand-title">{{ title || "公式推导" }}</span>' +
          '</div>' +
          '<div class="math-expand-actions">' +
            '<button v-if="mainTex" type="button" class="math-expand-btn" :class="{ copied: copiedKey === \'main\' }" @click.stop="copyLatex(mainTex, \'main\')" title="复制主公式 LaTeX">{{ copiedKey === \'main\' ? \'已复制\' : \'复制\' }}</button>' +
            '<button v-if="hasDetails" type="button" class="math-expand-btn math-expand-toggle" :aria-expanded="String(expanded)" @click.stop="toggleExpand">' +
              '<span>{{ expandLabel }}</span>' +
              '<svg class="math-expand-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 4.5 3 3 3-3"/></svg>' +
            '</button>' +
            '<button v-if="!inLightbox" type="button" class="math-expand-btn math-expand-zoom-btn" @click.stop="openZoom" title="放大并展开详细推导" aria-label="放大并展开详细推导">' +
              '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9"/></svg>' +
            '</button>' +
          '</div>' +
        '</header>' +
        '<div v-if="mainTex" class="math-expand-main" data-math-display="true" :data-tex="mainTex">' +
          '<div class="math-katex-body" v-html="mainHtml"></div>' +
        '</div>' +
        '<div v-if="expanded && hasDetails" class="math-expand-body">' +
          '<div class="math-expand-toolbar">' +
            '<div class="math-expand-tabs" role="tablist">' +
              '<button v-if="safeSteps.length" type="button" role="tab" :aria-selected="String(mode === \'steps\')" :class="{ active: mode === \'steps\' }" @click="mode = \'steps\'">逐步推导</button>' +
              '<button v-if="safeSteps.length > 1" type="button" role="tab" :aria-selected="String(mode === \'all\')" :class="{ active: mode === \'all\' }" @click="mode = \'all\'">全部展开</button>' +
              '<button v-if="safeTerms.length" type="button" role="tab" :aria-selected="String(mode === \'terms\')" :class="{ active: mode === \'terms\' }" @click="mode = \'terms\'">符号拆解 ({{ safeTerms.length }})</button>' +
            '</div>' +
            '<span v-if="mode === \'steps\' && safeSteps.length" class="math-expand-counter">第 {{ stepIndex + 1 }} / {{ safeSteps.length }} 步</span>' +
          '</div>' +
          '<div v-if="mode === \'steps\' && activeStep" class="math-expand-stepper">' +
            '<div v-if="safeSteps.length > 1" class="math-expand-pills">' +
              '<button v-for="(st, i) in safeSteps" :key="i" type="button" class="math-step-pill" :class="{ active: i === stepIndex }" @click="selectStep(i)">' +
                '<span class="math-step-num">{{ i + 1 }}</span>' +
                '<span v-if="st.title" class="math-step-pill-label">{{ st.title }}</span>' +
              '</button>' +
            '</div>' +
            '<div class="math-step-card">' +
              '<div class="math-step-card-head">' +
                '<div class="math-step-card-title">' +
                  '<span class="math-step-index">Step {{ stepIndex + 1 }}</span>' +
                  '<span v-if="activeStep.title">{{ activeStep.title }}</span>' +
                  '<span v-if="activeStep.tag" class="math-step-tag">{{ activeStep.tag }}</span>' +
                '</div>' +
                '<button v-if="activeStep.tex" type="button" class="math-expand-btn" :class="{ copied: copiedKey === \'s-\' + stepIndex }" @click="copyLatex(activeStep.tex, \'s-\' + stepIndex)">{{ copiedKey === \'s-\' + stepIndex ? \'已复制\' : \'复制 LaTeX\' }}</button>' +
              '</div>' +
              '<div v-if="activeStep.tex" class="math-step-eq" v-html="renderTex(activeStep.tex, true)"></div>' +
              '<p v-if="activeStep.note" class="math-step-note" v-html="renderRich(activeStep.note)"></p>' +
              '<div v-if="activeStep.why" class="math-step-why-wrap">' +
                '<button type="button" class="math-step-why-btn" :aria-expanded="String(Boolean(openWhy[stepIndex]))" @click="toggleWhy(stepIndex)">{{ openWhy[stepIndex] ? \'收起细节推导\' : \'为什么这一步成立？\' }}</button>' +
                '<p v-if="openWhy[stepIndex]" class="math-step-why" v-html="renderRich(activeStep.why)"></p>' +
              '</div>' +
            '</div>' +
            '<div v-if="safeSteps.length > 1" class="math-step-nav">' +
              '<button type="button" class="math-expand-btn" :disabled="stepIndex <= 0" @click="selectStep(stepIndex - 1)">← 上一步</button>' +
              '<button type="button" class="math-expand-btn" :disabled="stepIndex >= safeSteps.length - 1" @click="selectStep(stepIndex + 1)">下一步 →</button>' +
            '</div>' +
          '</div>' +
          '<ol v-if="mode === \'all\' && safeSteps.length" class="math-expand-timeline">' +
            '<li v-for="(st, i) in safeSteps" :key="i" class="math-timeline-item">' +
              '<span class="math-timeline-dot">{{ i + 1 }}</span>' +
              '<div class="math-step-card">' +
                '<div class="math-step-card-head">' +
                  '<div class="math-step-card-title">' +
                    '<span v-if="st.title">{{ st.title }}</span>' +
                    '<span v-if="st.tag" class="math-step-tag">{{ st.tag }}</span>' +
                  '</div>' +
                  '<button v-if="st.tex" type="button" class="math-expand-btn" :class="{ copied: copiedKey === \'a-\' + i }" @click="copyLatex(st.tex, \'a-\' + i)">{{ copiedKey === \'a-\' + i ? \'已复制\' : \'复制\' }}</button>' +
                '</div>' +
                '<div v-if="st.tex" class="math-step-eq" v-html="renderTex(st.tex, true)"></div>' +
                '<p v-if="st.note" class="math-step-note" v-html="renderRich(st.note)"></p>' +
                '<div v-if="st.why" class="math-step-why-wrap">' +
                  '<button type="button" class="math-step-why-btn" :aria-expanded="String(Boolean(openWhy[i]))" @click="toggleWhy(i)">{{ openWhy[i] ? \'收起细节\' : \'细节说明\' }}</button>' +
                  '<p v-if="openWhy[i]" class="math-step-why" v-html="renderRich(st.why)"></p>' +
                '</div>' +
              '</div>' +
            '</li>' +
          '</ol>' +
          '<div v-if="mode === \'terms\' && safeTerms.length" class="math-terms-grid">' +
            '<div v-for="(t, i) in safeTerms" :key="i" class="math-term-card">' +
              '<div class="math-term-head">' +
                '<span class="math-term-sym" v-html="renderTex(t.symbol, false)"></span>' +
                '<span v-if="t.name" class="math-term-name">{{ t.name }}</span>' +
              '</div>' +
              '<p v-if="t.desc" class="math-term-desc" v-html="renderRich(t.desc)"></p>' +
            '</div>' +
          '</div>' +
          '<div v-if="takeaway" class="math-expand-takeaway" v-html="renderRich(takeaway)"></div>' +
        '</div>' +
      '</section>',
  };

  function registerVueHelpers(vueApp) {
    vueApp.component('KatexMath', {
      props: { tex: { type: String, default: '' }, display: { type: Boolean, default: false } },
      computed: {
        rendered: function () {
          return renderKatexTex(this.tex, this.display);
        },
      },
      mounted: function () {
        if (this.display && this.$el) attachToolbarToBox(this.$el);
      },
      updated: function () {
        if (this.display && this.$el) attachToolbarToBox(this.$el);
      },
      template:
        '<span v-if="!display" class="math-inline" :data-tex="tex" data-math-display="false" v-html="rendered"></span>' +
        '<div v-else class="math-display" data-visual="math" data-zoomable="true" :data-tex="tex" data-math-display="true">' +
        '<div class="math-katex-body" v-html="rendered"></div>' +
        '</div>',
    });
    vueApp.component('MathExpand', MathExpandComponent);
  }

  function injectPageStyles(styles, selectorPrefix) {
    if (!styles || !styles.length) return;
    styles.forEach(function (item) {
      if (!item || !item.css) return;
      var style = document.createElement('style');
      style.dataset.mdDynamicStyle = 'true';
      style.textContent = item.scoped ? (selectorPrefix + ' {\n' + item.css + '\n}') : item.css;
      document.head.appendChild(style);
      dynamicStyleNodes.push(style);
    });
  }

  function attachToolbarToBox(box) {
    if (!box || box.dataset.customToolbar === 'true' || box.querySelector(':scope > .visual-toolbar')) return;
    var bar = document.createElement('div');
    bar.className = 'visual-toolbar';
    bar.setAttribute('aria-label', '视觉操作');

    if (box.dataset.visual === 'math') {
      var copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'visual-action-btn';
      copyBtn.title = '复制 LaTeX';
      copyBtn.setAttribute('aria-label', copyBtn.title);
      copyBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="5.5" y="5.5" width="8.5" height="8.5" rx="2"/><path d="M3.5 10.5h-.3A1.2 1.2 0 0 1 2 9.3V3.2A1.2 1.2 0 0 1 3.2 2h6.1a1.2 1.2 0 0 1 1.2 1.2v.3"/></svg>';
      copyBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var tex = box.getAttribute('data-tex') || '';
        if (!tex || !app.copyText) return;
        app.copyText('$$\n' + tex + '\n$$').then(function () {
          copyBtn.classList.add('copied');
          copyBtn.title = '已复制';
          setTimeout(function () { copyBtn.classList.remove('copied'); copyBtn.title = '复制 LaTeX'; }, 1400);
        });
      });
      bar.appendChild(copyBtn);
    }

    var zoomBtn = document.createElement('button');
    zoomBtn.type = 'button';
    zoomBtn.className = 'visual-action-btn visual-zoom-btn';
    zoomBtn.title = '放大';
    zoomBtn.setAttribute('aria-label', '放大');
    zoomBtn.innerHTML =
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9"/></svg>';
    zoomBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (app.openLightbox) app.openLightbox(box);
    });
    bar.appendChild(zoomBtn);
    box.appendChild(bar);
  }

  function attachVisualToolbars(root) {
    // Auto-enhance standalone inline SVGs (>= 96px) and bare images inside md-content
    root.querySelectorAll('svg').forEach(function (svg) {
      if (svg.closest('.katex, .callout-title, .review-ink-layer, .visual-toolbar, .figure-block, .fig-card, .icon-btn, button, a')) return;
      var rect = svg.getBoundingClientRect();
      if (rect.width >= 96 || rect.height >= 96 || Number(svg.getAttribute('width')) >= 96) {
        if (!svg.parentElement.hasAttribute('data-zoomable')) {
          var wrap = document.createElement('div');
          wrap.className = 'figure-block visual-block svg-wrap';
          wrap.dataset.visual = 'svg';
          wrap.dataset.zoomable = 'true';
          svg.parentNode.insertBefore(wrap, svg);
          wrap.appendChild(svg);
        }
      }
    });
    root.querySelectorAll('p > img').forEach(function (img) {
      var p = img.parentElement;
      if (!p || p.children.length !== 1 || p.textContent.trim()) return;
      p.dataset.visual = 'image';
      p.dataset.zoomable = 'true';
      p.style.position = 'relative';
    });
    root.querySelectorAll('.html-page-stage').forEach(function (stage) {
      stage.dataset.visual = 'widget';
      stage.dataset.zoomable = 'true';
      stage.style.position = 'relative';
    });

    root.querySelectorAll('[data-zoomable="true"]').forEach(attachToolbarToBox);
  }

  // Re-measure against the original viewBox, never against our previously padded bounds.
  var originalBounds = new WeakMap();
  function unclipMermaidSvg(svg) {
    try {
      var bbox = svg.getBBox();
      if (!bbox || bbox.width <= 0 || bbox.height <= 0) return;
      var minX = bbox.x;
      var minY = bbox.y;
      var maxX = bbox.x + bbox.width;
      var maxY = bbox.y + bbox.height;
      if (!originalBounds.has(svg)) {
        var base = svg.viewBox && svg.viewBox.baseVal;
        originalBounds.set(svg, base && { x: base.x, y: base.y, width: base.width, height: base.height });
      }
      var vb = originalBounds.get(svg);
      if (vb && vb.width > 0 && vb.height > 0) {
        minX = Math.min(minX, vb.x);
        minY = Math.min(minY, vb.y);
        maxX = Math.max(maxX, vb.x + vb.width);
        maxY = Math.max(maxY, vb.y + vb.height);
      }
      var pad = 18;
      var vx = Math.floor(minX - pad);
      var vy = Math.floor(minY - pad);
      var vw = Math.ceil(maxX - minX + pad * 2);
      var vh = Math.ceil(maxY - minY + pad * 2);
      svg.setAttribute('viewBox', vx + ' ' + vy + ' ' + vw + ' ' + vh);
      svg.removeAttribute('height');
      svg.style.width = Math.min(vw, 960) + 'px';
      svg.style.maxWidth = '100%';
      svg.style.height = 'auto';
      svg.style.overflow = 'visible';
    } catch (_) {}
  }

  function requestIframeMeasurements(root) {
    var theme = app.getTheme ? app.getTheme() : (document.documentElement.dataset.theme || 'light');
    root.querySelectorAll('iframe.html-embed-frame').forEach(function (iframe) {
      if (iframe.contentWindow) {
        try {
          iframe.contentWindow.postMessage({ type: 'md-preview-measure' }, '*');
          iframe.contentWindow.postMessage({ type: 'markink-theme', theme: theme }, '*');
        } catch (_) {}
      }
      if (!iframe._measureLoadBound) {
        iframe._measureLoadBound = true;
        iframe.addEventListener('load', function () {
          var currentTheme = app.getTheme ? app.getTheme() : (document.documentElement.dataset.theme || 'light');
          try {
            if (iframe.contentWindow) {
              iframe.contentWindow.postMessage({ type: 'md-preview-measure' }, '*');
              iframe.contentWindow.postMessage({ type: 'markink-theme', theme: currentTheme }, '*');
            }
          } catch (_) {}
        });
      }
    });
  }

  // Sandboxed iframe intrinsic height bridge (opaque origin: never touches contentDocument!)
  window.addEventListener('message', function (e) {
    if (!e.data) return;
    var hover = e.data.type === 'md-preview-hover' && typeof e.data.on === 'boolean';
    if (!hover && (e.data.type !== 'md-preview-resize' || !Number.isFinite(e.data.height) ||
        e.data.height <= 0 || e.data.height > 100000)) return;
    document.querySelectorAll('iframe.html-embed-frame').forEach(function (iframe) {
      if (iframe.contentWindow !== e.source) return;
      if (hover) {
        iframe.parentElement.classList.toggle('frame-hover', e.data.on);
        return;
      }
      var targetH = Math.max(120, Math.ceil(e.data.height));
      var currentH = parseFloat(iframe.style.height) || iframe.getBoundingClientRect().height || 0;
      if (Math.abs(targetH - currentH) >= 2) {
        iframe.style.height = targetH + 'px';
        if (app.syncCanvasStage) app.syncCanvasStage();
        document.dispatchEvent(new Event('preview:geometry'));
      }
    });
  });

  // Re-measure Mermaid / iframes / canvas stage when hidden <details> panels open
  document.querySelector('.paper').addEventListener('toggle', function (e) {
    var details = e.target;
    if (!details || details.tagName !== 'DETAILS' || !details.open) return;
    details.querySelectorAll('.mermaid svg').forEach(unclipMermaidSvg);
    requestIframeMeasurements(details);
    if (app.syncCanvasStage) app.syncCanvasStage();
    document.dispatchEvent(new Event('preview:visuals'));
  }, true);

  function renderVisuals(scope, runInlineScripts) {
    var root = scope || document.getElementById('md-content') || document;
    var pageMeta = app.getCurrentPageMeta ? app.getCurrentPageMeta() : null;
    var myGen = ++renderGen;

    if (pageMeta && pageMeta.pageStyles) {
      injectPageStyles(pageMeta.pageStyles, '.paper .md-content');
    }

    // 1. Mount document-level Vue / MDX app ONLY when hasDocumentVue is true
    if (pageMeta && pageMeta.hasDocumentVue && typeof window.Vue !== 'undefined') {
      try {
        var mdRoot = document.getElementById('md-content');
        if (mdRoot) {
          var vapp = window.Vue.createApp({ setup: buildVueSetupFn(pageMeta.vueSetup) });
          registerVueHelpers(vapp);
          // Preserve html-live DOM nodes (including listeners) across Vue mount without double-executing scripts
          var fragments = new Map();
          mdRoot.querySelectorAll('.html-live-widget').forEach(function (box, i) {
            box.dataset.liveSlot = String(i);
            fragments.set(String(i), Array.from(box.childNodes));
            box.replaceChildren();
          });
          var staticHtml = mdRoot.innerHTML;
          try {
            vapp.mount(mdRoot);
          } catch (err) {
            mdRoot.innerHTML = staticHtml;
            throw err;
          } finally {
            mdRoot.querySelectorAll('.html-live-widget[data-live-slot]').forEach(function (box) {
              var saved = fragments.get(box.dataset.liveSlot);
              if (saved) box.replaceChildren.apply(box, saved);
            });
          }
          activeVueApps.push(vapp);
        }
      } catch (err) {
        var errBox = document.createElement('div');
        errBox.className = 'widget-error';
        errBox.textContent = 'Vue 渲染错误：' + err.message;
        root.prepend(errBox);
      }
    }

    // 2. Mount isolated ```vue SFC islands (never touches surrounding Markdown prose)
    if (typeof window.Vue !== 'undefined') {
      root.querySelectorAll('.vue-island[data-vue-island]').forEach(function (island) {
        var mountEl = island.querySelector('.vue-island-mount');
        if (!mountEl) return;
        try {
          var cfg = JSON.parse(island.getAttribute('data-vue-island'));
          var tplEl = island.querySelector('template.vue-island-tpl');
          var templateHtml = cfg.template != null ? cfg.template : (tplEl ? tplEl.innerHTML : '');
          var scopeId = 'vue-s-' + (++scopeCounter);
          island.setAttribute('data-vue-scope', scopeId);
          if (cfg.styles && cfg.styles.length) {
            injectPageStyles(cfg.styles, '[data-vue-scope="' + scopeId + '"]');
          }
          var islandApp = window.Vue.createApp({
            render: cfg.render ? new Function('Vue', cfg.render)(window.Vue) : undefined,
            template: cfg.render ? undefined : templateHtml,
            setup: buildVueSetupFn(cfg),
          });
          registerVueHelpers(islandApp);
          islandApp.mount(mountEl);
          activeVueApps.push(islandApp);
        } catch (err) {
          mountEl.innerHTML = '<div class="widget-error">Vue 组件错误：' + String(err.message).replace(/</g, '&lt;') + '</div>';
        }
      });

      // 2b. Mount declarative ```math-expand / ```derivation blocks without document-wide Vue compilation
      root.querySelectorAll('.math-expand-host[data-math-expand]').forEach(function (host) {
        try {
          var props = JSON.parse(host.getAttribute('data-math-expand'));
          var expandApp = window.Vue.createApp(MathExpandComponent, props);
          expandApp.mount(host);
          activeVueApps.push(expandApp);
        } catch (err) {
          host.innerHTML = '<div class="widget-error">公式展开组件错误：' + escapeHtmlInline(err.message) + '</div>';
        }
      });
    }

    // 3. Execute inline scripts ONLY on dynamic standalone page swap (initial HTML load already ran them once!)
    if (runInlineScripts) {
      root.querySelectorAll('script:not([type="application/json"])').forEach(function (oldScript) {
        if (oldScript._mdExecuted) return;
        var s = document.createElement('script');
        Array.from(oldScript.attributes).forEach(function (attr) { s.setAttribute(attr.name, attr.value); });
        s.textContent = oldScript.textContent;
        s._mdExecuted = true;
        oldScript.replaceWith(s);
      });
    }

    // 4. Request intrinsic height measurement on sandboxed HTML iframes
    requestIframeMeasurements(root);

    // 5. Chart.js (tracked in activeCharts for clean disposal & live dark-mode sync!)
    function getThemeColors() {
      var cs = getComputedStyle(document.documentElement);
      var dark = document.documentElement.dataset.theme === 'dark';
      return {
        dark: dark,
        main: (cs.getPropertyValue('--text-main') || '').trim() || (dark ? '#ececf0' : '#1d1d1f'),
        text: (cs.getPropertyValue('--text-muted') || '').trim() || (dark ? '#a1a1aa' : '#515154'),
        grid: (cs.getPropertyValue('--border-light') || '').trim() || (dark ? 'rgba(255,255,255,0.09)' : 'rgba(20,20,19,0.085)'),
      };
    }

    function applyChartTheme(chart, colors, explicitAuthored) {
      if (!chart || !chart.options) return;
      var c = colors || getThemeColors();
      var authored = explicitAuthored || chart._markinkAuthoredOptions || {};
      if (authored.color == null) chart.options.color = c.text;
      if (chart.options.scales) {
        Object.keys(chart.options.scales).forEach(function (k) {
          var s = chart.options.scales[k];
          if (!s) return;
          var original = (authored.scales && authored.scales[k]) || {};
          if (s.ticks && (!original.ticks || original.ticks.color == null)) s.ticks.color = c.text;
          if (s.grid && (!original.grid || original.grid.color == null)) s.grid.color = c.grid;
          if (s.border && (!original.border || original.border.color == null)) s.border.color = c.grid;
          if (s.title && (!original.title || original.title.color == null)) s.title.color = c.text;
        });
      }
      var title = authored.plugins && authored.plugins.title;
      if (chart.options.plugins && chart.options.plugins.title && (!title || title.color == null)) {
        chart.options.plugins.title.color = c.main;
      }
      var labels = authored.plugins && authored.plugins.legend && authored.plugins.legend.labels;
      if (chart.options.plugins && chart.options.plugins.legend && chart.options.plugins.legend.labels &&
          (!labels || labels.color == null)) {
        chart.options.plugins.legend.labels.color = c.text;
      }
    }
    app.applyChartTheme = function (chart, authored) {
      applyChartTheme(chart, getThemeColors(), authored);
    };

    if (typeof Chart !== 'undefined') {
      var colors = getThemeColors();
      Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
      Chart.defaults.color = colors.text;
      Chart.defaults.borderColor = colors.grid;
      root.querySelectorAll('canvas.md-chart').forEach(function (canvas) {
        if (canvas._chartDone) return;
        canvas._chartDone = true;
        try {
          var cfg = JSON.parse(canvas.getAttribute('data-chart'));
          // Keep a snapshot before Chart.js resolves and mutates option objects.
          var authoredOptions = JSON.parse(JSON.stringify(cfg.options || {}));
          var chartInst = new Chart(canvas.getContext('2d'), cfg);
          chartInst._markinkAuthoredOptions = authoredOptions;
          applyChartTheme(chartInst, colors);
          chartInst.update('none');
          activeCharts.push(chartInst);
        } catch (err) {
          var box = document.createElement('div');
          box.className = 'chart-error';
          box.textContent = 'Chart error: ' + err.message;
          canvas.replaceWith(box);
        }
      });
    }

    attachVisualToolbars(root);
    if (app.syncCanvasStage) app.syncCanvasStage();

    // 6. Mermaid after fonts ready, with light/dark theme variables and generation guard
    var renderMermaidNodes = function (nodes) {
      if (typeof mermaid === 'undefined' || !nodes.length) return Promise.resolve();
      var job = mermaidQueue.then(function () {
      if (myGen !== renderGen) return;
      nodes = nodes.filter(function (node) { return node.isConnected; });
      if (!nodes.length) return;
      var isDark = document.documentElement.dataset.theme === 'dark';
      nodes.forEach(function (node) {
        if (!node.dataset.mermaidSrc) {
          node.dataset.mermaidSrc = node.textContent || '';
        } else {
          node.removeAttribute('data-processed');
          node.textContent = node.dataset.mermaidSrc;
        }
      });
      mermaid.initialize({
        startOnLoad: false,
        theme: 'base',
        securityLevel: 'loose',
        fontFamily: getComputedStyle(document.body).fontFamily,
        flowchart: { htmlLabels: true, useMaxWidth: false, padding: 18, nodeSpacing: 46, rankSpacing: 52, curve: 'basis' },
        sequence: { useMaxWidth: false, boxMargin: 12, messageMargin: 36 },
        gantt: { useMaxWidth: false },
        themeVariables: isDark ? {
          darkMode: true,
          background: '#1c1c1f',
          primaryColor: '#233146',
          primaryBorderColor: '#409cff',
          primaryTextColor: '#ebebf0',
          secondaryColor: '#27272c',
          secondaryBorderColor: '#52525b',
          secondaryTextColor: '#ebebf0',
          tertiaryColor: '#2e271f',
          tertiaryBorderColor: '#d97706',
          tertiaryTextColor: '#ebebf0',
          lineColor: '#8e8e98',
          textColor: '#ebebf0',
          clusterBkg: '#222226',
          clusterBorder: '#3f3f46',
          edgeLabelBackground: '#1c1c1f',
          fontSize: '14px',
        } : {
          darkMode: false,
          background: '#ffffff',
          primaryColor: '#eef5ff',
          primaryBorderColor: '#0071e3',
          primaryTextColor: '#1d1d1f',
          secondaryColor: '#f5f5f7',
          secondaryBorderColor: '#a1a1a6',
          tertiaryColor: '#fff6ec',
          lineColor: '#6e6e73',
          textColor: '#1d1d1f',
          fontSize: '14px',
        },
      });
      return mermaid.run({ nodes: nodes }).then(function () {
        if (myGen !== renderGen) return;
        root.querySelectorAll('.mermaid svg').forEach(unclipMermaidSvg);
      });
      });
      mermaidQueue = job.catch(function (err) {
        console.error('Mermaid render failed:', err);
      });
      return mermaidQueue;
    };

    var renderMermaid = function () {
      if (myGen !== renderGen || typeof mermaid === 'undefined') return Promise.resolve();
      var nodes = Array.from(root.querySelectorAll('.mermaid'));
      if (!nodes.length) return Promise.resolve();
      return renderMermaidNodes(nodes);
    };

    app._rethemeVisuals = function () {
      if (typeof Chart !== 'undefined') {
        var c = getThemeColors();
        Chart.defaults.color = c.text;
        Chart.defaults.borderColor = c.grid;
        activeCharts.forEach(function (ch) {
          applyChartTheme(ch, c);
          try { ch.update('none'); } catch (_) {}
        });
      }
      var nodes = Array.from(root.querySelectorAll('.mermaid[data-mermaid-src]'));
      if (nodes.length) {
        renderMermaidNodes(nodes).then(function () {
          attachVisualToolbars(root);
          if (app.syncCanvasStage) app.syncCanvasStage();
          document.dispatchEvent(new Event('preview:geometry'));
        });
      }
    };

    var fontsReady = (document.fonts && document.fonts.ready) ? document.fonts.ready : Promise.resolve();
    return fontsReady.then(renderMermaid).then(function () {
      if (myGen !== renderGen) return;
      attachVisualToolbars(root);
      if (app.syncCanvasStage) app.syncCanvasStage();
      document.dispatchEvent(new Event('preview:visuals'));
      document.dispatchEvent(new Event('preview:geometry'));
    });
  }

  document.addEventListener('markink:theme', function () {
    if (app._rethemeVisuals) app._rethemeVisuals();
  });

  app.disposeVisuals = disposeVisuals;
  app.renderVisuals = renderVisuals;
  app.attachToolbarToBox = attachToolbarToBox;
})();
