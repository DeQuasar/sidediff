import type { EngineInterface } from 'claude-code'
import { atom, update } from 'claude-code'

import type { ChangesFile, ChangesView } from '../types'
import { FILES_SHAPE, INITIAL, PANE, TITLE, VIEW_SHAPE } from './store'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], FILES_SHAPE)
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

export const DEMO_FILES: ChangesFile[] = [
  {
    path: 'app/Billing/InvoiceMailer.php',
    added: 14,
    removed: 3,
    isUntracked: false,
    isBinary: false,
  },
  {
    path: 'app/Billing/LedgerReconciler.php',
    added: 1200,
    removed: 0,
    isUntracked: true,
    isBinary: false,
  },
  {
    path: 'app/Billing/RetryPolicy.php',
    added: 22,
    removed: 0,
    isUntracked: true,
    isBinary: false,
  },
  {
    path: 'resources/js/components/InvoiceRow.tsx',
    added: 6,
    removed: 6,
    isUntracked: false,
    isBinary: false,
  },
  {
    path: 'tests/Feature/InvoiceMailerTest.php',
    added: 31,
    removed: 2,
    isUntracked: false,
    isBinary: false,
  },
]
export const DEMO_PATCH = `@@ -18,9 +18,20 @@ final class InvoiceMailer
     public function send(Invoice $invoice): void
     {
-        $this->mailer->to($invoice->customer->email)
-            ->send(new InvoiceIssued($invoice));
-        $invoice->markSent();
+        $attempt = 0;
+
+        while (true) {
+            try {
+                $this->mailer->to($invoice->customer->email)
+                    ->send(new InvoiceIssued($invoice));
+                break;
+            } catch (TransportException $e) {
+                if (! $this->retry->shouldRetry(++$attempt)) {
+                    throw $e;
+                }
+                usleep($this->retry->delayMicros($attempt));
+            }
+        }
+
+        $invoice->markSent(attempts: $attempt + 1);
     }
 }`

const DEMO_LONG = [
  '@@ -0,0 +1,1200 @@',
  '+<?php',
  '+',
  '+namespace App\\Billing;',
  '+',
  '+final class LedgerReconciler',
  '+{',
  ...Array.from({ length: 298 }, (_, i) => [
    `+    public function reconcileBatch${i + 1}(Ledger $ledger): int`,
    '+    {',
    `+        return $ledger->entries()->where('batch', ${i + 1})->sum('amount');`,
    '+    }',
  ]).flat(),
  '+}',
].join('\n')

export const DEMO_PATCHES: Record<string, string> = {
  'app/Billing/LedgerReconciler.php': DEMO_LONG,
  'app/Billing/InvoiceMailer.php': DEMO_PATCH,
  'app/Billing/RetryPolicy.php': `@@ -0,0 +1,18 @@
+<?php
+
+namespace App\\Billing;
+
+final class RetryPolicy
+{
+    public function __construct(private int $maxAttempts = 3) {}
+
+    public function shouldRetry(int $attempt): bool
+    {
+        return $attempt < $this->maxAttempts;
+    }
+
+    public function delayMicros(int $attempt): int
+    {
+        return 200_000 * (2 ** ($attempt - 1));
+    }
+}`,
  'resources/js/components/InvoiceRow.tsx': `@@ -12,7 +12,7 @@ export function InvoiceRow({ invoice }: Props) {
   return (
     <tr>
       <td>{invoice.number}</td>
-      <td>{invoice.sentAt ? 'Sent' : 'Pending'}</td>
+      <td>{invoice.sentAt ? \`Sent (\${invoice.attempts})\` : 'Pending'}</td>
       <td>{formatMoney(invoice.total)}</td>
     </tr>
   )`,
  'tests/Feature/InvoiceMailerTest.php': `@@ -40,6 +40,18 @@ final class InvoiceMailerTest extends TestCase
         $this->assertTrue($invoice->fresh()->isSent());
     }
 
+    public function test_it_retries_a_failed_send(): void
+    {
+        Mail::shouldReceive('to->send')
+            ->twice()
+            ->andThrow(new TransportException('down'), null);
+
+        $this->mailer->send($invoice = Invoice::factory()->create());
+
+        $this->assertSame(2, $invoice->fresh()->attempts);
+    }
+
     public function test_it_gives_up_after_three_attempts(): void
     {`,
}

export async function showDemo($: EngineInterface): Promise<void> {
  await update($, files, () => DEMO_FILES)
  await update(
    $,
    view,
    (v): ChangesView => ({
      ...v,
      base: 'head',
      branch: 'fix/invoice-mail-retry',
      baseLabel: 'demo',
      copies: [],
      selected: 'app/Billing/InvoiceMailer.php',
      patchPath: 'app/Billing/InvoiceMailer.php',
      patch: DEMO_PATCH,
      snippet: null,
      matches: [],
      actions: [],
      listTop: 0,
      isFollowing: false,
      query: '',
      hits: null,
      note: null,
      isDemo: true,
    }),
  )
  await $.ui.open({ id: PANE, title: TITLE, focus: true })
  void $.ui.focus({ requestId: PANE, key: 'search' }).catch(() => undefined)
}
