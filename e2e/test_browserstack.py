import json
import os
import unittest

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait


class DeployedSimulatorTest(unittest.TestCase):
    def test_navigate_from_simulate_to_compare(self):
        site = os.environ["SIMULATOR_URL"].rstrip("/")
        options = webdriver.ChromeOptions()
        options.browser_version = "latest"
        options.set_capability("bstack:options", {
            "userName": os.environ["BROWSERSTACK_USERNAME"],
            "accessKey": os.environ["BROWSERSTACK_ACCESS_KEY"],
            "os": "Windows",
            "osVersion": "11",
            "projectName": "Homeostasis Simulator",
            "buildName": "Deployment " + os.getenv("GITHUB_RUN_ID", "local"),
            "sessionName": "Navigate from Simulate to Compare",
        })
        driver = webdriver.Remote("https://hub-cloud.browserstack.com/wd/hub", options=options)
        self.addCleanup(driver.quit)
        status, reason = "failed", "Compare navigation did not complete"
        try:
            driver.get(site + "/#/simulate")
            wait = WebDriverWait(driver, 30)
            wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, '[data-page="simulate"] h1')))
            wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, 'nav a[href="#/compare"]'))).click()
            wait.until(EC.url_to_be(site + "/#/compare"))
            heading = wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, '[data-page="compare"] h1')))
            self.assertEqual(heading.text, "Compare")
            status, reason = "passed", "Compare route and heading verified"
        finally:
            driver.execute_script("browserstack_executor: " + json.dumps({
                "action": "setSessionStatus", "arguments": {"status": status, "reason": reason}
            }))
