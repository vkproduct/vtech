/* global globalThis */
/*
 * Cart Goals storefront widget.
 *
 * Plain browser script (no build step: theme app extension assets are served as-is).
 * The first part is a pure "core" (math + HTML rendering) that the app's admin preview
 * and the unit tests reuse through `globalThis.CartGoalsCore`. The second part runs only
 * on a storefront page that has the widget's config.
 *
 * Money: the Ajax Cart API returns amounts in cents of the cart (presentment) currency.
 * Thresholds are set in the shop's base currency and converted with Shopify.currency.rate.
 */
(function (root) {
  "use strict";

  var GIFT_PROP = "_cart_goals_gift";

  // ------------------------------------------------------------------------
  // Core
  // ------------------------------------------------------------------------

  /** Threshold (major units, shop currency) -> cents of the presentment currency. */
  function toCents(major, rate) {
    var r = Number(rate) > 0 ? Number(rate) : 1;
    return Math.round(Number(major) * r * 100);
  }

  function giftVariantIds(config) {
    var ids = {};
    (config.tiers || []).forEach(function (t) {
      if (t.reward === "gift" && t.giftVariantId) ids[String(t.giftVariantId)] = true;
    });
    return ids;
  }

  function isOwnTitle(title, config) {
    var own = config.discount && config.discount.title;
    return !!own && String(title || "").trim() === String(own).trim();
  }

  /** Sum of our own discount on a line (gift lines get 100% off from us). */
  function ownLineDiscount(item, config) {
    var sum = 0;
    (item.line_level_discount_allocations || []).forEach(function (a) {
      var title = a.discount_application && a.discount_application.title;
      if (isOwnTitle(title, config)) sum += Number(a.amount) || 0;
    });
    return sum;
  }

  /**
   * Cart value compared with the thresholds, in cents.
   *  - "original": items at their prices, before any discount.
   *  - "discounted": after the store's discounts, but never after our own discount
   *    (otherwise reaching a discount tier could push the cart back under it).
   * One unit of each gift variant is left out, so the gift never counts towards its own goal.
   */
  function cartBase(cart, config) {
    if (!cart || !cart.items) return 0;
    var gifts = giftVariantIds(config);
    var giftSeen = {};
    var total = 0;
    cart.items.forEach(function (item) {
      var qty = Number(item.quantity) || 0;
      if (qty <= 0) return;
      var line =
        config.base === "discounted"
          ? (Number(item.final_line_price) || 0) + ownLineDiscount(item, config)
          : Number(item.original_line_price) || 0;
      var vid = String(item.variant_id);
      if (gifts[vid] && !giftSeen[vid]) {
        giftSeen[vid] = true;
        line -= Math.round(line / qty);
      }
      total += line;
    });
    if (config.base === "discounted") {
      (cart.cart_level_discount_applications || []).forEach(function (app) {
        if (!isOwnTitle(app.title, config)) total -= Number(app.total_allocated_amount) || 0;
      });
    }
    return Math.max(0, total);
  }

  /** Where the cart stands relative to the tiers. Reached means base >= threshold. */
  function progress(baseCents, config, rate) {
    var tiers = (config.tiers || []).map(function (t) {
      return { tier: t, cents: toCents(t.amount, rate) };
    });
    var reached = 0;
    tiers.forEach(function (t) {
      if (baseCents >= t.cents) reached += 1;
    });
    var max = tiers.length ? tiers[tiers.length - 1].cents : 0;
    var next = reached < tiers.length ? tiers[reached] : null;
    return {
      base: baseCents,
      tiers: tiers,
      reached: reached,
      next: next,
      remaining: next ? next.cents - baseCents : 0,
      fill: max > 0 ? Math.min(100, Math.max(0, (baseCents / max) * 100)) : 0,
    };
  }

  function formatMoney(cents, currency, locale) {
    var amount = cents / 100;
    try {
      var whole = Math.round(amount) === amount;
      return new Intl.NumberFormat(locale || "en", {
        style: "currency",
        currency: currency || "USD",
        minimumFractionDigits: whole ? 0 : undefined,
      }).format(amount);
    } catch (e) {
      return (currency ? currency + " " : "") + amount.toFixed(2);
    }
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /** Which of the four texts applies. */
  function pickText(state, config, context, cartEmpty) {
    var t = config.texts || {};
    if (cartEmpty && context === "product") return t.empty || t.none || "";
    if (state.reached === 0) return t.none || "";
    if (state.reached < state.tiers.length) return t.partial || "";
    return t.all || "";
  }

  /** Fills {remaining} {threshold} {goal} {reward} {rewards}; the template itself is escaped. */
  function fillText(template, state, config, money) {
    var bold = config.style && config.style.boldAmount;
    var amount = function (cents) {
      var s = escapeHtml(money(cents));
      return bold ? "<strong>" + s + "</strong>" : s;
    };
    var reachedTiers = state.tiers.slice(0, state.reached).map(function (t) {
      return t.tier;
    });
    var last = reachedTiers[reachedTiers.length - 1];
    var first = state.tiers[0];
    var values = {
      remaining: state.next ? amount(state.remaining) : "",
      threshold: state.next ? amount(state.next.cents) : first ? amount(first.cents) : "",
      goal: escapeHtml(state.next ? state.next.tier.goalLabel : first ? first.tier.goalLabel : ""),
      reward: escapeHtml(last ? last.rewardLabel : ""),
      rewards: escapeHtml(
        reachedTiers
          .map(function (t) {
            return t.rewardLabel;
          })
          .join(", "),
      ),
    };
    return escapeHtml(template).replace(/\{(remaining|threshold|goal|reward|rewards)\}/g, function (_, k) {
      return values[k];
    });
  }

  function styleVars(style) {
    var s = style || {};
    var vars = [
      "--cg-text:" + (s.textColor || "#1a1a1a"),
      "--cg-bg:" + (s.bgColor || "transparent"),
      "--cg-bar:" + (s.barColor || "#008060"),
      "--cg-track:" + (s.trackColor || "#dfe3e8"),
      "--cg-radius:" + (Number(s.radius) || 0) + "px",
      "--cg-size:" + (Number(s.fontSize) || 15) + "px",
      "--cg-weight:" + (s.fontWeight || "400"),
      "--cg-style:" + (s.italic ? "italic" : "normal"),
      "--cg-align:" + (s.align || "center"),
    ];
    if (s.fontFamily) vars.push("--cg-font:" + s.fontFamily);
    return escapeHtml(vars.join(";"));
  }

  /**
   * HTML of the widget.
   * opts: { cart, rate, currency, locale, context: "cart" | "product" }
   */
  function render(config, opts) {
    if (!config || config.enabled === false || !config.tiers || !config.tiers.length) return "";
    var cart = opts.cart || { items: [] };
    var cartEmpty = !cart.items || cart.items.length === 0 || !cart.item_count;
    var state = progress(cartBase(cart, config), config, opts.rate);
    var money = function (cents) {
      return formatMoney(cents, opts.currency || cart.currency, opts.locale);
    };
    var text = fillText(pickText(state, config, opts.context, cartEmpty), state, config, money);
    var maxCents = state.tiers[state.tiers.length - 1].cents || 1;

    var html = '<div class="cart-goals__box" style="' + styleVars(config.style) + '"';
    html += ' data-reached="' + state.reached + '" data-total="' + state.tiers.length + '">';
    html += '<p class="cart-goals__text" role="status" aria-live="polite">' + text + "</p>";
    html += '<div class="cart-goals__bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"';
    html += ' aria-valuenow="' + Math.round(state.fill) + '">';
    html += '<div class="cart-goals__fill" style="width:' + state.fill.toFixed(2) + '%"></div>';
    state.tiers.forEach(function (t, i) {
      var pos = Math.min(100, (t.cents / maxCents) * 100);
      var cls = "cart-goals__marker" + (i < state.reached ? " is-reached" : "");
      html += '<span class="' + cls + '" style="left:' + pos.toFixed(2) + '%"></span>';
    });
    html += "</div>";
    if (config.style && config.style.showLabels !== false) {
      html += '<div class="cart-goals__labels">';
      state.tiers.forEach(function (t, i) {
        var pos = Math.min(100, (t.cents / maxCents) * 100);
        var cls = "cart-goals__label" + (i < state.reached ? " is-reached" : "");
        html += '<span class="' + cls + '" style="left:' + pos.toFixed(2) + '%">';
        html += '<span class="cart-goals__label-name">' + escapeHtml(t.tier.goalLabel) + "</span>";
        html += '<span class="cart-goals__label-amount">' + escapeHtml(money(t.cents)) + "</span>";
        html += "</span>";
      });
      html += "</div>";
    }
    html += "</div>";
    return html;
  }

  /**
   * Gift lines to add or remove.
   * declined: variant ids the customer removed themselves (we do not force them back).
   */
  function giftActions(cart, config, rate, declined) {
    var result = { add: [], remove: [] };
    if (!config.gift || !config.gift.autoAdd || config.enabled === false) return result;
    var state = progress(cartBase(cart, config), config, rate);
    var items = (cart && cart.items) || [];
    var reachedGifts = {};
    state.tiers.forEach(function (t, i) {
      if (t.tier.reward === "gift" && t.tier.giftVariantId && i < state.reached) {
        reachedGifts[String(t.tier.giftVariantId)] = true;
      }
    });
    var inCart = {};
    items.forEach(function (item) {
      var vid = String(item.variant_id);
      inCart[vid] = true;
      var ours = item.properties && item.properties[GIFT_PROP];
      if (ours && !reachedGifts[vid]) result.remove.push(item.key);
    });
    if (!items.length) return result;
    Object.keys(reachedGifts).forEach(function (vid) {
      if (!inCart[vid] && !(declined && declined[vid])) result.add.push(vid);
    });
    return result;
  }

  var core = {
    GIFT_PROP: GIFT_PROP,
    toCents: toCents,
    cartBase: cartBase,
    progress: progress,
    formatMoney: formatMoney,
    escapeHtml: escapeHtml,
    pickText: pickText,
    fillText: fillText,
    render: render,
    giftActions: giftActions,
  };
  root.CartGoalsCore = core;

  // ------------------------------------------------------------------------
  // Storefront runtime
  // ------------------------------------------------------------------------

  if (typeof document === "undefined" || typeof window === "undefined") return;
  if (root.__cartGoalsStarted) return;

  function readJson(selector) {
    var el = document.querySelector(selector);
    if (!el) return null;
    try {
      return JSON.parse(el.textContent || "null");
    } catch (e) {
      return null;
    }
  }

  function start() {
    var config = readJson("script[data-cart-goals-config]");
    if (!config || config.enabled === false) return;
    root.__cartGoalsStarted = true;

    var Shopify = window.Shopify || {};
    var rootUrl = (Shopify.routes && Shopify.routes.root) || "/";
    var locale = document.documentElement.lang || Shopify.locale || "en";
    var rate = function () {
      return (Shopify.currency && Number(Shopify.currency.rate)) || 1;
    };
    var cart = readJson("script[data-cart-goals-cart]");
    var isCartPage = /\/cart\/?$/.test(window.location.pathname);
    var STORE = "cart-goals:";

    function session(key, value) {
      try {
        if (value === undefined) return JSON.parse(sessionStorage.getItem(STORE + key) || "{}");
        sessionStorage.setItem(STORE + key, JSON.stringify(value));
      } catch (e) {
        return {};
      }
    }

    // ---- mounting -------------------------------------------------------

    function makeMount(context, auto) {
      var el = document.createElement("div");
      el.className = "cart-goals";
      el.setAttribute("data-cart-goals-mount", "");
      el.setAttribute("data-context", context);
      if (auto) el.setAttribute("data-auto", auto);
      return el;
    }

    function first(selectors) {
      for (var i = 0; i < selectors.length; i++) {
        if (!selectors[i]) continue;
        try {
          var el = document.querySelector(selectors[i]);
          if (el) return el;
        } catch (e) {
          // invalid custom selector: ignore it
        }
      }
      return null;
    }

    var pl = config.placement || {};
    var DRAWERS = [
      "cart-drawer .drawer__inner",
      "#CartDrawer .drawer__inner",
      "#CartDrawer",
      "#cart-drawer",
      ".cart-drawer",
      "[data-cart-drawer]",
    ];

    function ensureAuto() {
      // Cart page: top of the page, or before the element the merchant chose.
      var hasCartBlock = document.querySelector('[data-cart-goals-mount]:not([data-auto])[data-context="cart"]');
      if (isCartPage && pl.cart !== "block" && !hasCartBlock && !document.querySelector('[data-auto="cart"]')) {
        if (pl.cart === "selector" && pl.cartSelector) {
          var target = first([pl.cartSelector]);
          if (target && target.parentNode) target.parentNode.insertBefore(makeMount("cart", "cart"), target);
        } else {
          var main = first(["main#MainContent", "main", "#MainContent", "#main"]);
          if (main) main.insertBefore(makeMount("cart", "cart"), main.firstChild);
        }
      }
      // Cart drawer (the theme may re-render it, so this runs again on DOM changes).
      if (pl.drawer !== false) {
        var drawer = first([pl.drawerSelector].concat(DRAWERS));
        if (drawer && !drawer.querySelector('[data-auto="drawer"]')) {
          drawer.insertBefore(makeMount("cart", "drawer"), drawer.firstChild);
          paint();
        }
      }
      // Product page: right after the add-to-cart form.
      if (
        pl.product === "auto" &&
        /\/products\//.test(window.location.pathname) &&
        !document.querySelector('[data-auto="product"]') &&
        !document.querySelector('[data-cart-goals-mount][data-context="product"]')
      ) {
        var form = first([pl.productSelector, 'main form[action*="/cart/add"]', 'form[action*="/cart/add"]']);
        if (form && form.parentNode) form.parentNode.insertBefore(makeMount("product", "product"), form.nextSibling);
      }
    }

    // ---- rendering ------------------------------------------------------

    function paint() {
      var mounts = document.querySelectorAll("[data-cart-goals-mount]");
      for (var i = 0; i < mounts.length; i++) {
        var el = mounts[i];
        var html = render(config, {
          cart: cart,
          rate: rate(),
          currency: (cart && cart.currency) || (Shopify.currency && Shopify.currency.active),
          locale: locale,
          context: el.getAttribute("data-context") || "cart",
        });
        if (el.__cgHtml !== html) {
          el.innerHTML = html;
          el.__cgHtml = html;
        }
      }
    }

    // ---- cart refresh ---------------------------------------------------

    var origFetch = window.fetch ? window.fetch.bind(window) : null;
    var refreshTimer = null;
    var busy = false;

    function cartUrl(path) {
      return rootUrl.replace(/\/$/, "") + path;
    }

    function getJson(path, body) {
      return origFetch(cartUrl(path), {
        method: body ? "POST" : "GET",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-Cart-Goals": "1" },
        body: body ? JSON.stringify(body) : undefined,
      }).then(function (r) {
        return r.json();
      });
    }

    function refresh() {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(function () {
        if (!origFetch) return;
        getJson("/cart.js")
          .then(function (c) {
            cart = c;
            paint();
            return syncGifts();
          })
          .catch(function () {});
      }, 120);
    }

    function syncGifts() {
      if (busy || !cart) return;
      var added = session("added");
      var declined = session("declined");
      // A gift we added that is gone while its goal is still reached: the customer removed it.
      var inCart = {};
      (cart.items || []).forEach(function (i) {
        inCart[String(i.variant_id)] = true;
      });
      var actions = giftActions(cart, config, rate(), declined);
      Object.keys(added).forEach(function (vid) {
        if (!inCart[vid] && actions.add.indexOf(vid) >= 0) {
          declined[vid] = true;
          delete added[vid];
          actions.add.splice(actions.add.indexOf(vid), 1);
        }
      });
      session("declined", declined);
      session("added", added);
      if (!actions.add.length && !actions.remove.length) return;

      busy = true;
      var chain = Promise.resolve();
      actions.remove.forEach(function (key) {
        chain = chain.then(function () {
          return getJson("/cart/change.js", { id: key, quantity: 0 });
        });
      });
      if (actions.add.length) {
        chain = chain.then(function () {
          return getJson("/cart/add.js", {
            items: actions.add.map(function (vid) {
              var props = {};
              props[GIFT_PROP] = "1";
              added[vid] = true;
              return { id: Number(vid), quantity: 1, properties: props };
            }),
          });
        });
      }
      return chain
        .then(function () {
          session("added", added);
          return getJson("/cart.js");
        })
        .then(function (c) {
          cart = c;
          busy = false;
          paint();
          // Let the theme redraw its cart; a classic cart page needs a reload to show the gift line.
          document.dispatchEvent(new CustomEvent("cart-goals:gift-changed", { detail: { cart: c } }));
          document.dispatchEvent(new CustomEvent("cart:refresh", { bubbles: true }));
          if (isCartPage) window.location.reload();
        })
        .catch(function () {
          busy = false;
        });
    }

    var CART_CHANGE = /\/cart\/(add|change|update|clear)(\.js|\.json)?(\?|$)|\/discount\//;

    function watchedUrl(url) {
      try {
        return CART_CHANGE.test(new URL(String(url), window.location.href).pathname);
      } catch (e) {
        return false;
      }
    }

    // Patch fetch and XHR: themes and apps change the cart through the Ajax API.
    if (origFetch) {
      window.fetch = function (input, init) {
        var url = typeof input === "string" ? input : input && input.url;
        var ours = init && init.headers && init.headers["X-Cart-Goals"];
        var p = origFetch(input, init);
        if (!ours && watchedUrl(url)) {
          p.then(refresh, refresh);
        }
        return p;
      };
    }
    if (window.XMLHttpRequest) {
      var open = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (method, url) {
        if (watchedUrl(url)) this.addEventListener("loadend", refresh);
        return open.apply(this, arguments);
      };
    }
    // Common theme events.
    ["cart:updated", "cart:change", "cart-drawer:open", "theme:cart:change", "ajaxProduct:added"].forEach(function (e) {
      document.addEventListener(e, refresh);
    });
    window.addEventListener("pageshow", function (e) {
      if (e.persisted) refresh();
    });

    // Themes re-render drawers; put our mount back when that happens.
    var moTimer = null;
    new MutationObserver(function () {
      clearTimeout(moTimer);
      moTimer = setTimeout(function () {
        ensureAuto();
        paint();
      }, 50);
    }).observe(document.body, { childList: true, subtree: true });

    ensureAuto();
    paint();
    if (!cart) refresh();
    else syncGifts();
  }

  root.__cartGoalsStart = start;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})(typeof globalThis !== "undefined" ? globalThis : this);
