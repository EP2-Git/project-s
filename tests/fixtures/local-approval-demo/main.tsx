import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from '@/components/ui/sonner';
import Login from '@/pages/Login';
import { ApprovalReviewRoute } from '../approval-review-route';
import '@/index.css';

createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <main className="min-h-screen bg-background py-6 text-foreground sm:py-10">
      <aside aria-label="Local booking approval demo" className="mx-auto mb-6 max-w-2xl rounded-lg border border-dashed p-4 text-sm">
        <p className="font-semibold">Local booking approval demo</p>
        <p className="mt-1 text-muted-foreground">
          This demo uses fictional meeting data. Sign in with the demo account from setup. Approving lets the agent try to book the meeting.
        </p>
      </aside>
      <Routes>
        <Route path="/login" element={<Login approvalDemo />} />
        <Route path="/authority/review" element={<ApprovalReviewRoute />} />
      </Routes>
      <Toaster />
    </main>
  </BrowserRouter>,
);
