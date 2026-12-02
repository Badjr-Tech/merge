import React from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import ErrorBoundary from './components/ErrorBoundary';
import { ToastProvider } from './context/ToastContext';
import { PlanProvider } from './context/PlanContext';
import AppShell from './layout/AppShell';
import PublicLayout from './layout/PublicLayout';
import Landing from './pages/Landing';
import Login from './pages/Login';
import Signup from './pages/Signup';
import AcceptInvite from './pages/AcceptInvite';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import Dashboard from './pages/Dashboard';
import Projects from './pages/Projects';
import NewProject from './pages/NewProject';
import ProjectDetail from './pages/ProjectDetail';
import MyTasks from './pages/MyTasks';
import Organization from './pages/Organization';
import Approvals from './pages/Approvals';
import PastProposals from './pages/PastProposals';
import Files from './pages/Files';
import { AIReviewer, AIReviewDetail } from './pages/AIReviewer';
import Compliance from './pages/Compliance';
import Calendar from './pages/Calendar';
import Team from './pages/Team';
import Settings from './pages/Settings';
import AnswerBank from './pages/AnswerBank';
import Partners from './pages/Partners';
import Review from './pages/Review';
import ApprovalReview from './pages/ApprovalReview';
import Referrals from './pages/Referrals';
import Staff from './pages/Staff';
import StaffOverview from './pages/StaffOverview';
import StaffTickets from './pages/StaffTickets';
import StaffUsers from './pages/StaffUsers';
import Contact from './pages/Contact';
import FAQ from './pages/FAQ';
import Support from './pages/Support';
import { Privacy, Terms, NotFoundPublic, Welcome } from './pages/Legal';
import CookieNotice from './components/CookieNotice';
import Analytics from './components/Analytics';
import { Loading } from './components/ui';

function RequireAuth({ children }) {
  const { isAuthenticated, ready } = useAuth();
  const location = useLocation();
  if (!ready) return <Loading label="Loading Merge…" />;
  if (!isAuthenticated) return <Navigate to="/login" state={{ from: location.pathname + location.search }} replace />;
  return children;
}

function RequireAdmin({ children }) {
  const { isAdmin } = useAuth();
  return isAdmin ? children : <Navigate to="/app" replace />;
}

// Signed-in people do not belong on the login or signup pages. `to` says where someone goes
// when they sign in or sign up WHILE on this page -- a new account lands on the welcome screen,
// not on an empty dashboard. Someone who merely arrives here already signed in still goes to the
// app, since that is what they asked for by typing the address.
//
// This has to be decided here. The page's own navigate() cannot win: the moment signing up flips
// isAuthenticated, this parent re-renders and redirects, and whatever the child asked for is
// replaced before it is ever shown.
function PublicOnly({ children, to }) {
  const { isAuthenticated, ready } = useAuth();
  const startedSignedOut = React.useRef(null);
  if (ready && startedSignedOut.current === null) startedSignedOut.current = !isAuthenticated;
  if (!ready) return <Loading />;
  return isAuthenticated ? <Navigate to={startedSignedOut.current && to ? to : '/app'} replace /> : children;
}

// Keyed on the pathname so a crash clears itself when you navigate somewhere else.
function RoutesWithBoundary({ children }) {
  const location = useLocation();
  return <ErrorBoundary routeKey={location.pathname}>{children}</ErrorBoundary>;
}

function NotFound() {
  return <div className="empty"><h3>Page not found</h3><p>That link doesn't go anywhere. <a href="/app">Back to Merge</a></p></div>;
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <PlanProvider>
        <ToastProvider>
          <Analytics />
          <CookieNotice />
          <RoutesWithBoundary>
          <Routes>
            <Route element={<PublicLayout />}>
              <Route path="/" element={<Landing />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/terms" element={<Terms />} />
              <Route path="/404" element={<NotFoundPublic />} />
              <Route path="/contact" element={<Contact />} />
              <Route path="/faq" element={<FAQ />} />
            </Route>
            <Route path="/login" element={<PublicOnly><Login /></PublicOnly>} />
            <Route path="/signup" element={<PublicOnly to="/app/welcome"><Signup /></PublicOnly>} />
            <Route path="/register" element={<Navigate to="/signup" replace />} />
            <Route path="/invite/:token" element={<AcceptInvite />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password/:token" element={<ResetPassword />} />
            <Route path="/review/:token" element={<Review />} />

            <Route path="/app" element={<RequireAuth><AppShell /></RequireAuth>}>
              <Route index element={<Dashboard />} />
              <Route path="welcome" element={<Welcome />} />
              <Route path="projects" element={<Projects />} />
              <Route path="projects/new" element={<NewProject />} />
              <Route path="projects/:id" element={<ProjectDetail />} />
              <Route path="tasks" element={<MyTasks />} />
              <Route path="organization" element={<Organization />} />
              <Route path="approvals" element={<Approvals />} />
              <Route path="approvals/:id" element={<ApprovalReview />} />
              <Route path="past-proposals" element={<PastProposals />} />
              <Route path="answer-bank" element={<AnswerBank />} />
              <Route path="partners" element={<Partners />} />
              <Route path="files" element={<Files />} />
              <Route path="ai-review" element={<AIReviewer />} />
              <Route path="ai-review/:id" element={<AIReviewDetail />} />
              <Route path="compliance" element={<Compliance />} />
              <Route path="calendar" element={<Calendar />} />
              <Route path="team" element={<RequireAdmin><Team /></RequireAdmin>} />
              <Route path="settings" element={<Settings />} />
              <Route path="referrals" element={<Referrals />} />
              <Route path="support" element={<Support />} />
              <Route path="staff" element={<Staff />} />
              <Route path="staff/overview" element={<StaffOverview />} />
              <Route path="staff/tickets" element={<StaffTickets />} />
              <Route path="staff/users" element={<StaffUsers />} />
              <Route path="*" element={<NotFound />} />
            </Route>

            {/* Legacy URLs from the previous version */}
            <Route path="/merge" element={<Navigate to="/app/projects/new" replace />} />
            <Route path="/api/projects" element={<Navigate to="/app/projects" replace />} />
            <Route path="/api/projects/:id/view" element={<LegacyProject />} />
            <Route path="/tools/*" element={<Navigate to="/app" replace />} />
            <Route path="/admin/*" element={<Navigate to="/app/team" replace />} />
            <Route path="*" element={<PublicLayout />}>
              <Route path="*" element={<NotFoundPublic />} />
            </Route>
          </Routes>
          </RoutesWithBoundary>
        </ToastProvider>
        </PlanProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

function LegacyProject() {
  const location = useLocation();
  const id = location.pathname.split('/')[3];
  return <Navigate to={`/app/projects/${id}`} replace />;
}
