import { Navigate } from 'react-router-dom'
import { useAuthStore } from '../../stores/authStore'

export default function RequirePermission({ permission, permissions = [], children }) {
  const hasPermission = useAuthStore((state) => state.hasPermission)
  const hasAnyPermission = useAuthStore((state) => state.hasAnyPermission)

  const allowed = permission ? hasPermission(permission) : hasAnyPermission(permissions)
  if (!allowed) {
    return <Navigate to="/403" replace />
  }

  return children
}
