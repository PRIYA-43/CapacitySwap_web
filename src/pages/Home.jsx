import { useEffect } from 'react';
import Navbar from '../components/layout/Navbar';
import Footer from '../components/layout/Footer';
import Hero from '../components/home/Hero';
import TrustSection from '../components/home/TrustSection';
import AboutSection from '../components/home/AboutSection';
import HowItWorks from '../components/home/HowItWorks';
import FeaturesSection from '../components/home/FeaturesSection';
import ProviderBenefits from '../components/home/ProviderBenefits';
import SeekerBenefits from '../components/home/SeekerBenefits';
import CTASection from '../components/home/CTASection';
import '../styles/landing-motion.css';

function Home() {
  useEffect(() => {
    if (!('IntersectionObserver' in window)) return undefined;

    const targets = document.querySelectorAll('.page-shell [data-reveal]');
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        });
      },
      { threshold: 0.14, rootMargin: '0px 0px -36px 0px' }
    );

    targets.forEach((target) => {
      target.classList.add('reveal-pending');
      observer.observe(target);
    });

    return () => observer.disconnect();
  }, []);

  return (
    <div className="page-shell">
      <Navbar />
      <main>
        <Hero />
        <TrustSection />
        <AboutSection />
        <HowItWorks />
        <FeaturesSection />
        <ProviderBenefits />
        <SeekerBenefits />
        <CTASection />
      </main>
      <Footer />
    </div>
  );
}

export default Home;
