import React from 'react';
import { Outlet, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { LayoutDashboard, Users, MapPin, Clock, LogOut, CalendarDays, CalendarOff, BarChart3, Radar, ClipboardList } from 'lucide-react';

const Layout = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const allNavItems = [
    { to: '/', icon: LayoutDashboard, label: 'Dashboard' },
    { to: '/attendance', icon: Clock, label: 'Attendance' },
    { to: '/calendar', icon: CalendarDays, label: 'Calendar' },
    { to: '/leave', icon: CalendarOff, label: 'Leave' },
    { to: '/analytics', icon: BarChart3, label: 'Analytics', managementOnly: true },
    { to: '/field-checks', icon: ClipboardList, label: 'Field Checks', adminOnly: true },
    { to: '/users', icon: Users, label: 'Users', adminOnly: true },
    { to: '/map', icon: MapPin, label: 'Map View' },
    { to: '/live', icon: Radar, label: 'Live Tracking', adminOnly: true },
  ];

  const isManagement = ['hr', 'ceo'].includes(user?.role) || user?.is_admin;
  const navItems = allNavItems.filter(
    (item) =>
      (!item.adminOnly || user?.is_admin) &&
      (!item.managementOnly || isManagement)
  );

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="sidebar-header">
          <img src="/logo.png" alt="EWMS" className="sidebar-logo" />
          <div className="sidebar-brand">
            <h2>EWMS</h2>
            <span className="sidebar-brand-sub">EBISU Workforce Management System</span>
          </div>
        </div>

        <nav className="sidebar-nav">
          {navItems.map(({ to, icon: Icon, label }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
            >
              <Icon size={19} />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="user-info">
            <div className="user-avatar">{user?.name?.charAt(0)}</div>
            <div className="user-details">
              <span className="user-name">{user?.name}</span>
              <span className="user-id">{user?.employee_id}</span>
            </div>
          </div>
          <button onClick={handleLogout} className="logout-btn">
            <LogOut size={18} />
          </button>
        </div>
      </aside>

      <main className="main-content">
        <Outlet />
      </main>
    </div>
  );
};

export default Layout;
