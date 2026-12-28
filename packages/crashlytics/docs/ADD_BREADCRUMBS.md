## Crashlytics Logs and Breadcrumbs

> [!IMPORTANT]
> Crashlytics Logs and Breadcrumbs is currently in **Private Preview** and available only for enrolled EAP (Early Access Program) customers. If you are not yet enrolled, please fill out the [sign-up form](https://forms.gle/FYADWGcA2k924Nqt7) to request access before configuring your application.

### What’s New: Session Breadcrumbs & Logs

While standard Crashlytics captures errors and stack traces, **Session Breadcrumbs & Logs** automatically captures the chronological sequence of events leading up to an error:

- 🛣️ **Route Navigations (Screen Views)**: Automatically records page/route transitions tagged with parameterized route templates (e.g., `/products/:id` instead of raw URLs containing PII).
- 🖱️ **User Click Interactions**: Records DOM button and link clicks leading up to a crash.
- 🌐 **Network Requests**: Records outbound `fetch` and `XMLHttpRequest` calls with HTTP status codes and latencies.
- 👁️ **Page Lifecycle & Visibility**: Tracks tab switching, page hide/show, and document load spans.
- 📝 **Custom Breadcrumb Logs**: Attach structured domain logs (e.g. checkout step, cart size) via OpenTelemetry.
- 📊 **Dedicated Timeline View**: Visualized chronologically under each crash event in the Firebase Console in the **Logs & Breadcrumbs** tab.

Internally, network traces and session logs are stored in **Cloud Trace** and **Cloud Logging**. Both services include monthly free allotments: Cloud Trace includes the first 2.5 million spans per month at no charge, and Cloud Logging includes the first 50 GiB processed per month for free. Learn more about [Cloud Trace pricing](https://cloud.google.com/products/observability/pricing#trace-pricing-summary) and [Cloud Logging pricing](https://cloud.google.com/products/observability/pricing#logging-pricing-summary).

### Prerequisites

1. You are a current member of the Crashlytics Logs and Breadcrumbs Private Preview
2. You have onboarded your web application with Crashlytics for Web

If you have not completed these steps, follow the [Crashlytics for Web getting started guide](https://firebase.google.com/docs/crashlytics/web/get-started) before continuing with Logs and Breadcrumbs setup.

**Don't want to do this manually?** Try pointing your agent at this doc to enable logs and breadcrumbs.

### Step 1: Enable Crashlytics Logs and Breadcrumbs

Run the following command using **Firebase CLI v15.35.0 or later**:

```sh
# Enable the logs breadcrumbs experiment and APIs
firebase experiments:enable crashlyticsWebBreadcrumbs
```

### Step 2: Update SDK Packages

Update your dependencies to ensure you have the latest `firebase` package containing the tracing and router modules:

```sh
npm install firebase
```

### Step 3: Add Breadcrumbs to your initialization

Breadcrumbs are off by default. To turn them on, pass `features: [breadcrumbs({ capture: all() })]` in the `CrashlyticsOptions` when initializing Crashlytics. The `capture` option chooses what is recorded via auto instrumentation libraries. `all()` adds all available instrumentations. Follow the guide for your framework:

- 🔺 [Next.js Setup Guide](../src/next/_enable_breadcrumbs.md)
- ⚛️ [**React Setup Guide**](../src/react/_enable_breadcrumbs.md)
- 🅰️ [**Angular Setup Guide**](../src/angular/_enable_breadcrumbs.md)

If you initialize Crashlytics directly without a framework integration, pass the option to `getCrashlytics()`:

```diff
-import { getCrashlytics } from 'firebase/crashlytics';
+import { getCrashlytics, breadcrumbs, all } from 'firebase/crashlytics';

-const crashlytics = getCrashlytics(app);
+const crashlytics = getCrashlytics(app, {
+  features: [breadcrumbs({ capture: all() })]
+});
```

**Note:** Crashlytics must be initialized with the same options everywhere in your app. Calling `getCrashlytics()` with different options for the same app throws an error. The `capture` set is part of the options (order does not matter).

#### Choose what to capture

To record only some breadcrumbs, pass the ones you want in `capture` instead of `all()`:

```ts
import {
  getCrashlytics,
  breadcrumbs,
  userActions,
  fetchRequests
} from 'firebase/crashlytics';

const crashlytics = getCrashlytics(app, {
  features: [breadcrumbs({ capture: [userActions(), fetchRequests()] })]
});
```

| Function              | What it records                                            |
| --------------------- | ---------------------------------------------------------- |
| `navigationTimings()` | Browser navigation timing for page loads                   |
| `webVitals()`         | Core Web Vitals                                            |
| `userActions()`       | Clicks                                                     |
| `fetchRequests()`     | `fetch` requests                                           |
| `xhrRequests()`       | `XMLHttpRequest` requests                                  |
| `documentLoads()`     | Document load timing                                       |
| `routeChanges()`      | Route navigations. Also needs navigation tracking (Step 5) |
| `lifecycleEvents()`   | The page moving to the foreground or the background        |

`breadcrumbs({ capture: [] })` records none of these. Custom logs (Step 6) are still recorded.

### Step 4: Verify Logs & Breadcrumbs appear

1. Run your application locally or deploy your app.
2. Perform a few user actions:
   - Click a button or link.
   - Trigger an API network request (`fetch`).
3. Trigger a test crash by adding a button that throws an error:

```ts
throw new Error('Testing Breadcrumbs');
```

4. Open the [Firebase Console Crashlytics Dashboard](https://console.firebase.google.com/u/0/project/_/crashlytics).
5. Select your project to view the newly logged crash report, and open the **Logs & Breadcrumbs** tab under **Events**.
6. You will see a chronological event stream. For example:
   - 🖱️ `click`: `button#add-to-cart`
   - 🌐 `http_request`: `POST /api/cart` (200 OK, 142ms)
   - 💥 `error`: Uncaught Error: Testing Breadcrumbs

>[!NOTE]
> **First-time setup delay:** The first time your project uses Cloud Trace, it automatically provisions a `_Trace` observability bucket after setup or when the first trace is sent. This one-time process typically takes a few minutes, though it can take up to 10 minutes before your first traces appear. While provisioning finishes, the **Logs & Breadcrumbs** tab may still prompt you to set up breadcrumbs or show no traces yet—wait a few minutes and refresh the page. If traces still do not appear after 10 minutes, see the [Cloud Trace storage troubleshooting guide](https://cloud.google.com/trace/docs/troubleshooting#verify-data-stored).

### (Optional) Step 5: Setup Navigation Tracking&nbsp;

With `capture: all()`, you get activities like network tracing, click tracking, and document load times automatically. Navigation tracking needs two things:

- `routeChanges()` in your `capture` list (`all()` includes it).
- Framework-specific configuration:
  - 🔺 [Next.js Setup Guide](../src/next/_navigation_tracking.md)
  - 🛣️ [**React Router Setup Guide**](../src/react-router/_navigation_tracking.md)
  - 🅰️ [**Angular Setup Guide**](../src/angular/_navigation_tracking.md)

Repeat Step 3\. You should now see navigation events like

- 📍 `route_change`: `/products/:id` (Screen view)

### (Optional) Step 6: Add custom logs

In addition to the automatic breadcrumbs you chose to capture (such as clicks, route changes, network requests, and page lifecycle events), you can emit custom diagnostic logs and attach key-value attributes anywhere in your application.

```ts
import { getCrashlytics, log } from 'firebase/crashlytics';

const crashlytics = getCrashlytics(app);

export function trackCheckoutStep(stepName: string, itemsCount: number) {
  log(crashlytics, `Checkout step reached: ${stepName}`, {
    'checkout.step': stepName,
    'checkout.items_count': itemsCount
  });
}
```

Repeat Step 3 triggering your custom log. You should now see custom log events in the Crashlytics Logs & Breadcrumbs tab\!

## Feedback & Support

As a private preview customer, your feedback directly shapes this feature before General Availability:

- ✉️ **Email us**: [crashlytics-web@google.com](mailto:crashlytics-web@google.com)
- 📝 **Feedback Form**: [Submit Feedback](https://forms.gle/Us8GM4YuYcYZyRNK9)
- 📚 **Documentation**:
  - [Get started with Crashlytics for Web](https://firebase.google.com/docs/crashlytics/web/get-started)
  - [Customize crash reports for Web](https://firebase.google.com/docs/crashlytics/web/customize-crash-reports)
