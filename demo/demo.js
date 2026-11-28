import { createTermsAnalyzerModule } from '../terms-analyzer/integration.js';

const SCENARIOS = {
  weather: {
    title: 'BreezeWeather — Local Forecast',
    description: 'Local weather forecast and daily rain alerts for your city.',
    text: 'We may collect precise geolocation information and share it with selected third-party advertising partners to provide personalized advertising. We track your browsing activity across partner apps using cookies and pixels to deliver targeted ads. We may retain certain information after account termination where required for legitimate business purposes.'
  },
  shop: {
    title: 'QuickCart — Online Store',
    description: 'Online store for household goods, checkout, and home shipping.',
    text: 'We collect your shipping address and payment details only to process your order and deliver items. We do not sell your personal data to advertisers. Cookies are used to keep items in your shopping cart and remember login settings. Order records are kept for seven years for tax compliance.'
  },
  unclear: {
    title: 'MinimalNotes — Simple Notes',
    description: 'Lightweight note-taking web app.',
    text: 'By using this service you agree to our standard conditions and applicable rules.'
  }
};

const module = createTermsAnalyzerModule();
const policyBox = document.getElementById('policy-container');
const previewRoot = document.getElementById('scopeguard-preview');
const heading = document.getElementById('site-heading');

async function runScenario(key) {
  const scenario = SCENARIOS[key];
  if (!scenario) return;

  heading.textContent = `${scenario.title.split('—')[0].trim()} — Sign Up`;
  policyBox.textContent = scenario.text;

  const analysis = await module.analyzeText(scenario.text, {
    title: scenario.title,
    description: scenario.description,
    hostname: 'demo.scopeguard.local'
  });

  module.renderCard(previewRoot, analysis, {
    siteLabel: scenario.title.split('—')[0].trim(),
    onContinue: () => {
      document.getElementById('agree-checkbox').checked = true;
    },
    onGoBack: () => {
      document.getElementById('agree-checkbox').checked = false;
    }
  });
}

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    runScenario(btn.dataset.scenario);
  });
});

document.getElementById('demo-form').addEventListener('submit', (e) => {
  e.preventDefault();
});

runScenario('weather');
