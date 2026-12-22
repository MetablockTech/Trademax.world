import { Navigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '../store/auth';
import ForcePasswordChange from './ForcePasswordChange';

export default function ProtectedRoute({ children }) {
  const { user, loading } = useAuthStore();
  const location = useLocation();
  if (loading) return <div className="min-h-screen flex items-center justify-center text-gray-400">Loading...</div>;
  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;
  // Credentials issued by someone else: nothing else until a new password is set.
  if (user.mustChangePassword) return <ForcePasswordChange />;
  return children;
}
