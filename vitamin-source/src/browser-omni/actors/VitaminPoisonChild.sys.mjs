/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * VitaminPoisonChild - Content process actor for poison tab activity
 *
 * Scrolls, dismisses cookie banners, and follows search results so the visit
 * looks like a real session to the trackers embedded in the page.
 *
 * Deliberately does NOT synthesise mouse events. Events created from script
 * carry isTrusted === false, so anti-bot systems reject them outright while
 * their mere presence is itself a bot signal. Scrolling and link navigation
 * below are real: they go through the browser, not through fake events.
 */

export class VitaminPoisonChild extends JSWindowActorChild {
  receiveMessage(message) {
    switch (message.name) {
      case "VitaminPoison:Scroll":
        this.doScroll(message.data);
        break;
      case "VitaminPoison:ScrollSequence":
        this.doScrollSequence(message.data);
        break;
      case "VitaminPoison:SimulateBehavior":
        this.simulateBehavior(message.data);
        break;
    }
    return null;
  }

  doScroll(data) {
    const { amount } = data;
    try {
      this.contentWindow.scrollBy({ top: amount, behavior: "smooth" });
    } catch (e) {
      // Window may have been closed
    }
  }

  doScrollSequence(data) {
    const { scrolls } = data;
    let index = 0;

    const doNext = () => {
      if (index >= scrolls.length) return;

      const { amount, delay } = scrolls[index];
      try {
        this.contentWindow.scrollBy({ top: amount, behavior: "smooth" });
      } catch (e) {
        return;
      }

      index++;
      if (index < scrolls.length) {
        this.contentWindow.setTimeout(doNext, delay);
      }
    };

    doNext();
  }

  // Main behavior entry point
  simulateBehavior(data) {
    const { sequence } = data;

    this.contentWindow.setTimeout(() => {
      // Any CAPTCHA means this tab is burnt - a scripted click cannot pass one,
      // so tell the parent to close it instead of pretending to solve it.
      if (this.detectCaptcha()) {
        this.sendAsyncMessage("VitaminPoison:CaptchaDetected", {});
        return;
      }

      this.handleCookieBanner();

      this.contentWindow.setTimeout(() => {
        this.executeSequence(sequence, 0);
      }, 500);
    }, 1000);
  }

  executeSequence(sequence, index) {
    if (index >= sequence.length) return;

    const action = sequence[index];
    const next = () => this.executeSequence(sequence, index + 1);

    try {
      switch (action.type) {
        case "pause":
          this.contentWindow.setTimeout(next, action.duration);
          break;

        case "scroll":
          this.simulateSmoothScroll(action.amount, action.duration, next);
          break;

        case "clickSearchResult":
          this.clickSearchResult(action.resultIndex, next);
          break;

        default:
          next();
      }
    } catch (e) {
      // Continue with next action even if one fails
      this.contentWindow.setTimeout(next, 100);
    }
  }

  // Smooth scroll with variable speed (faster in middle, slower at edges)
  simulateSmoothScroll(amount, duration, callback) {
    const steps = Math.max(5, Math.floor(duration / 50));
    let currentStep = 0;
    let scrolled = 0;

    const scrollStep = () => {
      if (currentStep >= steps) {
        callback();
        return;
      }

      // Ease-in-out for natural scroll feel
      let t = (currentStep + 1) / steps;
      t = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

      const targetScrolled = amount * t;
      const stepAmount = targetScrolled - scrolled;

      this.contentWindow.scrollBy({ top: stepAmount, behavior: "auto" });
      scrolled = targetScrolled;

      currentStep++;
      this.contentWindow.setTimeout(scrollStep, duration / steps);
    };

    scrollStep();
  }

  // Check if URL is safe to click
  isUrlSafe(href) {
    const lowerHref = href.toLowerCase();

    // BLOCK: Download file extensions
    const dangerousExtensions = [
      '.exe', '.msi', '.dmg', '.pkg', '.deb', '.rpm', '.appimage',
      '.zip', '.rar', '.7z', '.tar', '.gz', '.bz2',
      '.iso', '.img', '.bin',
      '.bat', '.cmd', '.sh', '.ps1', '.vbs', '.js',
      '.apk', '.ipa',
      '.torrent', '.magnet'
    ];
    for (const ext of dangerousExtensions) {
      if (lowerHref.includes(ext)) return false;
    }

    // BLOCK: Shopping/checkout/payment
    const shoppingPatterns = [
      'checkout', 'check-out', 'cart', 'basket', 'buy-now', 'buynow',
      'purchase', 'payment', 'pay-now', 'paynow', 'order-now', 'ordernow',
      'add-to-cart', 'addtocart', 'add-to-basket', 'billing',
      'subscribe', 'subscription', 'upgrade', 'pricing',
      '/pay/', '/buy/', '/order/', '/shop/cart', '/checkout/',
      'paypal', 'stripe.com', 'square.com'
    ];
    for (const pattern of shoppingPatterns) {
      if (lowerHref.includes(pattern)) return false;
    }

    // BLOCK: Login/signup/auth pages
    const authPatterns = [
      'login', 'log-in', 'signin', 'sign-in', 'signup', 'sign-up',
      'register', 'auth/', 'oauth', 'sso/', 'account/create',
      'forgot-password', 'reset-password', 'verify-email'
    ];
    for (const pattern of authPatterns) {
      if (lowerHref.includes(pattern)) return false;
    }

    // BLOCK: URL shorteners (hide destination)
    const shorteners = [
      'bit.ly', 'tinyurl', 't.co', 'goo.gl', 'ow.ly', 'is.gd',
      'buff.ly', 'adf.ly', 'bit.do', 'mcaf.ee', 'su.pr'
    ];
    for (const shortener of shorteners) {
      if (lowerHref.includes(shortener)) return false;
    }

    // BLOCK: Potentially dangerous sites
    const dangerousSites = [
      'malware', 'virus', 'crack', 'keygen', 'warez', 'torrent',
      'phishing', 'scam'
    ];
    for (const site of dangerousSites) {
      if (lowerHref.includes(site)) return false;
    }

    return true;
  }

  // Detect a CAPTCHA / bot wall. Detection only - none of these are solvable
  // from script, so the caller closes the tab and moves on.
  detectCaptcha() {
    try {
      const doc = this.document;

      if (this.contentWindow.location.href.includes("/sorry/")) return true;

      if (doc.querySelector(
        'iframe[src*="recaptcha"], .g-recaptcha, .recaptcha-checkbox, [data-sitekey], ' +
        '.rc-imageselect, [class*="rc-image"], .h-captcha, iframe[src*="hcaptcha"], ' +
        'iframe[src*="challenges.cloudflare.com"], .cf-turnstile'
      )) {
        return true;
      }

      const bodyText = doc.body?.innerText?.toLowerCase() || "";
      return bodyText.includes("unusual traffic") ||
             bodyText.includes("not a robot") ||
             bodyText.includes("verify you're human") ||
             bodyText.includes("captcha");
    } catch (e) {
      return false;
    }
  }

  // Try to handle cookie consent banners (accept to maximize tracking/poisoning).
  // ponytail: element.click() is untrusted but consent banners are plain site JS
  // with no bot checks, so it works. Anything that validates isTrusted won't.
  handleCookieBanner() {
    // Words that indicate we should NOT click (settings/manage buttons)
    const rejectWords = [
      'manage', 'settings', 'preferences', 'customize', 'customise',
      'options', 'reject', 'decline', 'deny', 'refuse', 'necessary only',
      'essential only', 'required only', 'learn more', 'more info',
      'privacy policy', 'cookie policy', 'details'
    ];

    // Priority 1: "Accept All" / "Allow All" buttons (best match)
    const priorityTexts = [
      'accept all', 'allow all', 'accept all cookies', 'allow all cookies',
      'i accept all', 'agree to all', 'enable all', 'yes, i accept',
      'accept and continue', 'agree and continue', 'accept & continue'
    ];

    // Priority 2: Generic accept buttons
    const acceptTexts = [
      'accept', 'agree', 'allow', 'i agree', 'i accept', 'got it',
      'ok', 'okay', 'yes', 'confirm', 'understood', 'i understand'
    ];

    // Specific framework selectors (known to be accept-all buttons)
    const frameworkSelectors = [
      '#onetrust-accept-btn-handler',
      '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
      '.CybotCookiebotDialogBodyButtonAccept',
      '[data-cookiebanner="accept_button"]',
      '.cc-accept', '.cc-allow',
      '.cmplz-accept', '#cmplz-accept',
      '.qc-cmp2-summary-buttons button:first-child',
      '#sp-cc-accept',
      '.fc-cta-consent',
      '.cky-btn-accept'
    ];

    const isButtonSafe = (text, ariaLabel) => {
      const combined = (text + ' ' + ariaLabel).toLowerCase();
      for (const word of rejectWords) {
        if (combined.includes(word)) return false;
      }
      return true;
    };

    const isVisible = (el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.top < this.contentWindow.innerHeight;
    };

    try {
      // First try: Known framework selectors
      for (const selector of frameworkSelectors) {
        try {
          const btn = this.document.querySelector(selector);
          if (btn && isVisible(btn)) {
            btn.click();
            return true;
          }
        } catch (e) {}
      }

      // Gather all clickable elements
      const allButtons = this.document.querySelectorAll('button, a[role="button"], [role="button"], input[type="button"], input[type="submit"]');
      let bestMatch = null;
      let bestPriority = 99;

      for (const btn of allButtons) {
        if (!isVisible(btn)) continue;

        const text = (btn.textContent || btn.innerText || '').toLowerCase().trim();
        const ariaLabel = (btn.getAttribute('aria-label') || '').toLowerCase();

        if (!isButtonSafe(text, ariaLabel)) continue;

        // Check priority 1 matches
        for (const pattern of priorityTexts) {
          if (text.includes(pattern) || ariaLabel.includes(pattern)) {
            if (bestPriority > 1) {
              bestMatch = btn;
              bestPriority = 1;
            }
            break;
          }
        }

        // Check priority 2 matches (only if no priority 1 found)
        if (bestPriority > 2) {
          for (const pattern of acceptTexts) {
            if (text === pattern || ariaLabel === pattern ||
                text.startsWith(pattern + ' ') || text.endsWith(' ' + pattern)) {
              bestMatch = btn;
              bestPriority = 2;
              break;
            }
          }
        }
      }

      if (bestMatch) {
        bestMatch.click();
        return true;
      }

      return false;
    } catch (e) {
      return false;
    }
  }

  // Find and follow a search result. The navigation is real - it is an
  // ordinary link activation, not a synthesised click event.
  clickSearchResult(resultIndex, callback) {
    try {
      // Common selectors for search results across different engines
      const selectors = [
        // Google
        'div.g a[href]:not([href*="google"])',
        'div[data-hveid] a[href^="http"]:not([href*="google"])',
        // DuckDuckGo
        'article[data-testid="result"] a[href]',
        'a.result__a',
        // Bing
        'li.b_algo h2 a',
        'li.b_algo a[href^="http"]',
        // Brave
        'div.snippet a[href^="http"]',
        // Yahoo
        'div.dd.algo a[href^="http"]',
        // Ecosia
        'a.result__link',
        // Generic fallbacks
        'main a[href^="http"]:not([href*="search"])',
        'article a[href^="http"]',
        '#search a[href^="http"]',
        '.results a[href^="http"]'
      ];

      let links = [];

      // Try each selector until we find links
      for (const selector of selectors) {
        try {
          const found = this.document.querySelectorAll(selector);
          if (found.length > 0) {
            // Filter out unsafe and non-result links
            links = Array.from(found).filter(link => {
              const href = link.href || "";
              const text = link.textContent || "";

              // Basic checks
              if (!href.startsWith("http")) return false;
              if (href.includes("google.com/search")) return false;
              if (href.includes("bing.com/search")) return false;
              if (href.includes("duckduckgo.com")) return false;
              if (href.includes("javascript:")) return false;
              if (text.length < 5) return false;

              // Safety check
              if (!this.isUrlSafe(href)) return false;

              return true;
            });

            if (links.length > 0) break;
          }
        } catch (e) {}
      }

      if (links.length === 0) {
        callback();
        return;
      }

      // Pick target link (bounded by available links)
      const targetIndex = Math.min(resultIndex, links.length - 1);
      const targetLink = links[targetIndex];

      // Pause before following, the way a reader would
      this.contentWindow.setTimeout(() => {
        try {
          targetLink.click();
        } catch (e) {}
        callback();
      }, 400 + Math.random() * 600);

    } catch (e) {
      callback();
    }
  }
}
