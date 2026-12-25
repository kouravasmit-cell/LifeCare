import { Link, useOutletContext } from 'react-router-dom';

const DASHBOARD_CARDS = [
  {
    id: 'profile',
    to: '/dashboard/profile',
    title: 'My Profile',
    icon: '◉',
    description: 'View your account details.',
  },
  {
    id: 'records',
    to: '/dashboard/medical-records',
    title: 'Medical Records',
    icon: '▤',
    description: 'Your records will appear here when added.',
  },
  {
    id: 'uploads',
    to: '/dashboard/upload-reports',
    title: 'Upload Reports',
    icon: '↑',
    description: 'Secure report uploads are not set up yet.',
  },
  {
    id: 'doctors',
    to: '/dashboard/doctor-information',
    title: 'Doctor Information',
    icon: '+',
    description: 'Doctor information will appear here when added.',
  },
];

export function DashboardPage() {
  const { userName } = useOutletContext();

  return (
    <>
      <section className="welcome-panel">
        <div className="welcome-copy">
          <p className="welcome-kicker">WELCOME TO LIFECARE</p>
          <h2>Hello, {userName.split('@')[0]}</h2>
          <p>
            Your personal healthcare space is ready. Visit a section to manage
            your profile and health information.
          </p>
        </div>
        <div className="welcome-symbol" aria-hidden="true">
          +
        </div>
      </section>

      <div className="section-heading">
        <div>
          <p className="section-kicker">YOUR ACCOUNT</p>
          <h2>Explore your dashboard</h2>
        </div>
        <p className="section-helper">Choose a section to get started</p>
      </div>

      <div className="dashboard-cards">
        {DASHBOARD_CARDS.map((card) => (
          <Link className="dashboard-card" key={card.id} to={card.to}>
            <span
              className={`card-icon card-icon-${card.id}`}
              aria-hidden="true"
            >
              {card.icon}
            </span>
            <span className="dashboard-card-title">{card.title}</span>
            <span className="dashboard-card-description">
              {card.description}
            </span>
            <span className="card-arrow" aria-hidden="true">
              →
            </span>
          </Link>
        ))}
      </div>
    </>
  );
}

export default DashboardPage;
